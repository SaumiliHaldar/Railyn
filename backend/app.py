import os
import copy
import html
import asyncio
import re
import uuid
import requests
import random
import zlib
from jose import jwt
from datetime import datetime
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, HTTPException, Depends, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, Field
from typing import List, Optional
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
import live_alerts, shared_mem, pricing, ticket_qr
import razorpay
from mailer import trigger_email
from bson.objectid import ObjectId
from bson.errors import InvalidId
from pymongo.errors import DuplicateKeyError
import logging
import redis.asyncio as aioredis
import json

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger("railyn")

load_dotenv()

# Global variables for MongoDB
MONGO_URI = os.getenv("MONGO_URI", "mongodb://localhost:27017")
CLERK_SECRET_KEY = os.getenv("CLERK_SECRET_KEY")
# Global variables for Razorpay
RAZORPAY_KEY_ID = os.getenv("RAZORPAY_KEY_ID")
RAZORPAY_KEY_SECRET = os.getenv("RAZORPAY_KEY_SECRET")
rzp_client = razorpay.Client(auth=(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET))

DB_NAME = "railyn"
COACH_PREFIX = {"1AC": "H", "2AC": "A", "3AC": "B", "Sleeper": "S", "General": "GS"}
# Berth by seat position within a bay (index = seat % bay size).
BERTHS_8 = ["SU", "LB", "MB", "UB", "LB", "MB", "UB", "SL"]  # Sleeper / 3AC / General
BERTHS_6 = ["SU", "LB", "UB", "LB", "UB", "SL"]              # 2AC

def new_pnr() -> str:
    return f"{random.randrange(10**10):010d}"

def wl_baseline(train_number: str, cls: str) -> int:
    """Deterministic 0-120 waitlist offset (weighted low) so WL numbers look realistic."""
    return int((random.Random(f"{train_number}-{cls}").random() ** 1.5) * 120)
client = None
JWKS_CACHE = None

def get_jwks():
    global JWKS_CACHE
    if not JWKS_CACHE and CLERK_SECRET_KEY:
        res = requests.get("https://api.clerk.com/v1/jwks", headers={"Authorization": f"Bearer {CLERK_SECRET_KEY}"})
        if res.status_code == 200:
            JWKS_CACHE = res.json()
    return JWKS_CACHE

security = HTTPBearer()

def verify_token(credentials: HTTPAuthorizationCredentials = Depends(security)):
    token = credentials.credentials
    try:
        jwks = get_jwks()
        # verify_exp re-enabled — tokens must not be expired
        payload = jwt.decode(token, jwks, algorithms=["RS256"], options={"verify_aud": False})
        return payload
    except Exception as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {str(e)}")

security_optional = HTTPBearer(auto_error=False)

ADMIN_USER_IDS = {u.strip() for u in os.getenv("ADMIN_USER_IDS", "").split(",") if u.strip()}

def oid(value: str) -> ObjectId:
    """Malformed id -> clean 404 instead of a 500."""
    try:
        return ObjectId(value)
    except (InvalidId, TypeError):
        raise HTTPException(status_code=404, detail="Booking not found")

def clerk_primary_email(user_id: str) -> Optional[str]:
    """The account's real email from Clerk, so tickets never go to an address the client typed."""
    try:
        res = requests.get(f"https://api.clerk.com/v1/users/{user_id}",
                           headers={"Authorization": f"Bearer {CLERK_SECRET_KEY}"}, timeout=5)
        if res.status_code != 200:
            return None
        u = res.json()
        return next((e["email_address"] for e in u.get("email_addresses", []) if e["id"] == u.get("primary_email_address_id")), None)
    except requests.RequestException:
        return None

def verify_token_optional(credentials: Optional[HTTPAuthorizationCredentials] = Depends(security_optional)):
    try:
        return verify_token(credentials) if credentials else None
    except HTTPException:
        return None

async def create_indexes(db):
    logger.info("Creating MongoDB indexes for high-speed queries...")
    # 1. Schedules Indexes (Crucial for train search O(1) matching & O(1) joins)
    await db.schedules.create_index("station_code")
    await db.schedules.create_index([("train_number", 1), ("station_code", 1), ("id", 1)])
    
    # 2. Trains Index (Crucial for train metadata lookup in joins)
    await db.trains.create_index("number", unique=True)
    
    # 3. Bookings Indexes (Crucial for sub-millisecond PNR fetches and replay prevention)
    await db.bookings.create_index("pnr", unique=True)
    await db.bookings.create_index("user_id")
    # One payment -> one booking, enforced by the DB (closes the check-then-insert race).
    # Partial on string so bookings without a payment id (null) don't collide.
    pay_idx = (await db.bookings.index_information()).get("razorpay_payment_id_1")
    if pay_idx and not pay_idx.get("unique"):
        await db.bookings.drop_index("razorpay_payment_id_1")  # legacy non-unique version
    await db.bookings.create_index(
        "razorpay_payment_id", unique=True,
        partialFilterExpression={"razorpay_payment_id": {"$type": "string"}},
    )

    # 4. Users: one row per Clerk user (register_user upserts by user_id).
    await db.users.create_index("user_id", unique=True)
    logger.info("Indexes created successfully!")

@asynccontextmanager
async def lifespan(app: FastAPI):
    global client
    # Fail closed: without these, login or payment checks would silently be skipped.
    missing = [k for k in ("CLERK_SECRET_KEY", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "FRONTEND_ORIGINS") if not os.getenv(k)]
    if missing:
        raise RuntimeError(f"Missing required env vars: {', '.join(missing)}")
    logger.info("Connecting to MongoDB...")
    client = AsyncIOMotorClient(MONGO_URI)
    app.state.db = client[DB_NAME]
    
    # Programmatically initialize crucial query indexes for high performance search
    await create_indexes(app.state.db)
    
    # Upstash Redis is required: a missing/bad REDIS_URL or failed ping stops startup.
    logger.info("Connecting to Upstash Redis...")
    app.state.redis = aioredis.from_url(os.environ["REDIS_URL"], decode_responses=True)
    await app.state.redis.ping()
    
    # Initialize Shared Memory for seat inventory
    logger.info("Initializing Shared Memory Box...")
    await shared_mem.init_shm(app.state.db)
    
    yield
    logger.info("Closing MongoDB connection, cleaning up SHM, and closing Redis...")
    client.close()
    shared_mem.cleanup()
    await app.state.redis.close()

# Rate limiter setup
limiter = Limiter(key_func=get_remote_address)

app = FastAPI(title="Railyn API", lifespan=lifespan)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("FRONTEND_ORIGINS", "").split(",") if o.strip()],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- Models ---
class Passenger(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    age: int = Field(ge=1, le=120)
    gender: Optional[str] = "Male"

class BookingRequest(BaseModel):
    train_number: str
    train_name: str
    from_stn: str
    to_stn: str
    departure: str
    arrival: str
    travel_date: str
    class_type: str
    passengers: List[Passenger] = Field(min_length=1, max_length=6)  # IR limit per booking
    user_name: Optional[str] = None
    razorpay_order_id: Optional[str] = None
    razorpay_payment_id: Optional[str] = None
    razorpay_signature: Optional[str] = None

class CancelRequest(BaseModel):
    booking_id: str
    passenger_names: Optional[List[str]] = None

class DelayRequest(BaseModel):
    train_number: str
    delay_hours: int

class SwapRequest(BaseModel):
    old_booking_id: str
    new_train_number: str

class UserRequest(BaseModel):
    email: str
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    image_url: Optional[str] = None

class SavedPassengerRequest(BaseModel):
    name: str
    age: int
    gender: str

class ContactMessageRequest(BaseModel):
    name: str
    email: str
    subject: Optional[str] = "Support Request"
    message: str

class PaymentOrderRequest(BaseModel):
    amount: int # Amount in INR
    currency: str = "INR"

# --- Routes ---

@app.get("/healthz")
@limiter.limit("20/minute")
def health_check(request: Request):
    return {"status": "ok"}

@app.post("/contact")
@limiter.limit("3/minute")
async def contact_support(request: Request, msg: ContactMessageRequest, background_tasks: BackgroundTasks):
    db = request.app.state.db
    
    # 1. Log message to MongoDB database for auditing & administrative lead management (Enterprise Standard)
    message_doc = {
        "name": msg.name,
        "email": msg.email,
        "subject": msg.subject,
        "message": msg.message,
        "status": "UNREAD",
        "created_at": datetime.now()
    }
    await db.contact_messages.insert_one(message_doc)
    
    # 2. Dispatch email to operational support mailbox in the background if RESEND_API_KEY is configured
    resend_api_key = os.getenv("RESEND_API_KEY")
    if resend_api_key:
        name, email, subject, message = (html.escape(str(x)) for x in (msg.name, msg.email, msg.subject, msg.message))
        html_body = f"""
        <h3>New Contact Message received on Railyn</h3>
        <hr/>
        <p><b>From Name:</b> {name}</p>
        <p><b>From Email:</b> {email}</p>
        <p><b>Subject:</b> {subject}</p>
        <p><b>Message:</b></p>
        <p style="white-space: pre-wrap; background: #f8fafc; padding: 16px; border-radius: 8px; border: 1px solid #e2e8f0; font-family: monospace;">{message}</p>
        """
        
        def send_resend_email():
            try:
                payload = {
                    "from": "Railyn Support <onboarding@resend.dev>",
                    "to": "haldar.saumili843@gmail.com",
                    "subject": f"Railyn Support: {msg.subject}",
                    "html": html_body
                }
                headers = {
                    "Authorization": f"Bearer {resend_api_key}",
                    "Content-Type": "application/json"
                }
                res = requests.post("https://api.resend.com/emails", json=payload, headers=headers, timeout=10)
                if res.status_code == 200:
                    logger.info("Resend support email dispatched successfully!")
                else:
                    logger.error(f"Resend email dispatch failed with code {res.status_code}: {res.text}")
            except Exception as e:
                logger.error(f"Exception during Resend email dispatch: {e}")
        
        background_tasks.add_task(send_resend_email)

    return {"status": "success", "message": "Your message has been registered. Operational support has been notified."}

@app.get("/stn_search")
@limiter.limit("30/minute")
async def station_search(request: Request, q: str):
    db = request.app.state.db
    # Escape special regex characters to prevent injection/ReDoS attacks
    safe_q = re.escape(q)
    # Search by code or name using regex (case-insensitive)
    query = {"$or": [
        {"code": {"$regex": f"^{safe_q}", "$options": "i"}},
        {"name": {"$regex": safe_q, "$options": "i"}}
    ]}
    
    # We want to return top 10 stations
    cursor = db.stations.find(query, {"_id": 0}).limit(10)
    stations = await cursor.to_list(length=10)
    return {"results": stations}

@app.get("/trn_search")
@limiter.limit("20/minute")
async def train_search(request: Request, from_stn: str, to_stn: str):
    db = request.app.state.db
    from_stn = from_stn.upper()
    to_stn = to_stn.upper()

    # 1. Check Upstash Redis Cache first
    cache_key = f"railyn:search:{from_stn}:{to_stn}"
    trains = None
    try:
        cached_data = await request.app.state.redis.get(cache_key)
        if cached_data:
            trains = json.loads(cached_data)
            logger.info(f"Cache Hit for search: {from_stn} -> {to_stn}")
    except Exception as e:
        logger.error(f"Redis cache read error: {e}")

    if trains is None:
        # We need to find trains where from_stn occurs BEFORE to_stn in the schedule.
        # We use MongoDB Aggregation to perform this complex join efficiently.
        pipeline = [
            {"$match": {"station_code": from_stn}},
            {"$lookup": {
                "from": "schedules",
                "let": {"t_num": "$train_number", "f_id": "$id"},
                "pipeline": [
                    {"$match": {
                        "$expr": {
                            "$and": [
                                {"$eq": ["$train_number", "$$t_num"]},
                                {"$eq": ["$station_code", to_stn]},
                                {"$gt": ["$id", "$$f_id"]} # Arrival must be after departure
                            ]
                        }
                    }}
                ],
                "as": "dest"
            }},
            {"$match": {"dest": {"$ne": []}}},
            {"$lookup": {
                "from": "trains",
                "localField": "train_number",
                "foreignField": "number",
                "as": "train_info"
            }},
            {"$unwind": "$train_info"},
            {"$unwind": "$dest"},
            {"$project": {
                "_id": 0,
                "train_number": "$train_number",
                "train_name": "$train_info.name",
                "type": "$train_info.type",
                "departure": "$departure",
                "arrival": "$dest.arrival",
                "duration_h": "$train_info.duration_h",
                "duration_m": "$train_info.duration_m",
                "seat_inventory": "$train_info.seat_inventory",
                "distance": "$train_info.distance"
            }},
            {"$sort": {"departure": 1}}
        ]

        cursor = db.schedules.aggregate(pipeline)
        trains = await cursor.to_list(length=100)
        logger.info(f"Cache Miss for search: {from_stn} -> {to_stn}. Fetched from MongoDB.")

        # Cache static results in Upstash Redis for 1 hour (3600 seconds)
        try:
            await request.app.state.redis.set(cache_key, json.dumps(trains), ex=3600)
        except Exception as e:
            logger.error(f"Redis cache write error: {e}")
    
    # Inject real-time seat counts from shared memory
    for t in trains:
        t_num = t["train_number"]
        real_inv = {}
        for cls in shared_mem.CLASSES:
            count = shared_mem.get_seats(t_num, cls)
            if count is not None:
                if count <= 0:
                    count = -wl_baseline(t_num, cls)
                real_inv[cls] = count
        if real_inv:
            t["seat_inventory"] = real_inv
            
        # Add dynamic pricing and waitlist probability for each class
        fares = {}
        probabilities = {}
        dist = t.get("distance", 100) # Use real distance if available, else default
        t_type = t.get("type", "Express")
        
        for cls in shared_mem.CLASSES:
            fares[cls] = pricing.FareEngine.calculate_fare(dist, cls, t_type)["total"]
            
            # Smart Waitlist Probability Heuristic
            count = t["seat_inventory"].get(cls, 0)
            if count > 0:
                probabilities[cls] = "99%"
            else:
                wl_pos = abs(count) + 1
                # Calculate a realistic probability percentage based on waitlist length
                rng2 = random.Random(f"{t_num}-{cls}-prob")
                base_prob = 95 - (wl_pos * 1.2)
                variation = rng2.randint(-5, 5)
                prob_percent = int(max(5, min(95, base_prob + variation)))
                probabilities[cls] = f"{prob_percent}%"
                    
        t["fares"] = fares
        t["wl_probabilities"] = probabilities

    return {"results": trains}

@app.post("/book_tkt")
@limiter.limit("10/minute")
async def book_ticket(request: Request, booking: BookingRequest, background_tasks: BackgroundTasks, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    # 1. Fetch train
    train = await db.trains.find_one({"number": booking.train_number})
    if not train:
        raise HTTPException(status_code=404, detail="Train not found")
        
    # 1b. Validate travel date — reject past dates at the server level
    try:
        travel_date_obj = datetime.strptime(booking.travel_date, "%Y-%m-%d").date()
    except (ValueError, AttributeError):
        raise HTTPException(status_code=400, detail="Invalid travel date format. Use YYYY-MM-DD.")
    if travel_date_obj < datetime.utcnow().date():
        raise HTTPException(status_code=400, detail="Travel date cannot be in the past.")

    # 2. Verify Payment (CRITICAL SECURITY FIX)
    dist = train.get("distance", 100)
    t_type = train.get("type", "Express")
    recalculated_fare = sum(pricing.FareEngine.calculate_fare(dist, booking.class_type, t_type, p.age)["total"] for p in booking.passengers)
    
    if not (booking.razorpay_order_id and booking.razorpay_payment_id and booking.razorpay_signature):
        raise HTTPException(status_code=400, detail="Missing payment details")
    try:
        rzp_client.utility.verify_payment_signature({
            'razorpay_order_id': booking.razorpay_order_id,
            'razorpay_payment_id': booking.razorpay_payment_id,
            'razorpay_signature': booking.razorpay_signature,
        })
        payment = rzp_client.payment.fetch(booking.razorpay_payment_id)
    except Exception as e:  # bad signature or Razorpay API error
        raise HTTPException(status_code=400, detail=f"Payment verification failed: {e}")
    if payment['status'] not in ['captured', 'authorized']:
        raise HTTPException(status_code=400, detail="Payment not captured")
    if int(payment['amount']) < recalculated_fare * 100:  # Razorpay amounts are in paisa
        raise HTTPException(status_code=400, detail="Payment amount mismatch")
    # Early replay check so seats aren't reserved for nothing (the unique index is the real guard).
    if await db.bookings.find_one({"razorpay_payment_id": booking.razorpay_payment_id}):
        raise HTTPException(status_code=400, detail="Payment already used for another booking")

    # 3. Handle Seat Inventory Atomically
    seat_inv = train.get("seat_inventory", {})
    if booking.class_type not in seat_inv:
        raise HTTPException(status_code=400, detail="Invalid class type")
        
    num_passengers = len(booking.passengers)
    account_email = await asyncio.to_thread(clerk_primary_email, user_id)
    status = "CNF"
    wl_position = 0
    assigned_passengers = []
    
    # Generate unique transaction ID for WAL crash resilience tracking
    tx_id = str(uuid.uuid4())
    
    # Attempt atomic process-safe reservation
    success, remaining_seats = shared_mem.reserve_seats_atomic(
        booking.train_number, booking.class_type, num_passengers, tx_id=tx_id
    )
    
    if success:
        # Sync the new inventory count to MongoDB
        await db.trains.update_one(
            {"number": booking.train_number},
            {"$set": {f"seat_inventory.{booking.class_type}": remaining_seats}}
        )
        
        # Assign seats for each passenger with CORRECT COACH PREFIX
        coach_prefix = COACH_PREFIX.get(booking.class_type, "S")
        coach_num = random.randint(1, 3) if booking.class_type in ["Sleeper", "3AC"] else 1
        coach = f"{coach_prefix}{coach_num}"
        
        start_seat = random.randint(1, 72 - num_passengers)
        for i, p in enumerate(booking.passengers):
            assigned_passengers.append({
                "name": p.name,
                "age": p.age,
                "gender": p.gender,
                "coach": coach,
                "seat": start_seat + i,
                "status": "CNF"
            })
    else:
        # Waitlist logic
        status = "WL"
        wl_count = await db.bookings.count_documents({
            "train_number": booking.train_number,
            "class_type": booking.class_type,
            "status": "WL"
        })
        wl_position = wl_count + wl_baseline(booking.train_number, booking.class_type) + 1
        for p in booking.passengers:
            assigned_passengers.append({
                "name": p.name,
                "age": p.age,
                "gender": p.gender,
                "coach": "WL",
                "seat": wl_position,
                "status": "WL"
            })

    pnr = new_pnr()

    # Create booking record with tx_id for crash recovery mapping
    booking_record = {
        "tx_id": tx_id,
        "user_id": user_id,
        "user_name": booking.user_name or "Unknown User",
        "user_email": account_email,
        "pnr": pnr,
        "train_number": booking.train_number,
        "train_name": booking.train_name,
        "from_stn": booking.from_stn,
        "to_stn": booking.to_stn,
        "departure": booking.departure,
        "arrival": booking.arrival,
        "duration_h": train.get("duration_h"),  # Actual journey duration from DB
        "duration_m": train.get("duration_m"),
        "travel_date": booking.travel_date,
        "class_type": booking.class_type,
        "passengers": assigned_passengers,
        "status": status,
        "wl_position": wl_position if status == "WL" else None,
        "total_fare": recalculated_fare,
        "razorpay_payment_id": booking.razorpay_payment_id,
        "created_at": datetime.now()
    }
    
    async def release_seats():
        if success:
            remaining = shared_mem.update_seats(booking.train_number, booking.class_type, num_passengers)
            await db.trains.update_one({"number": booking.train_number}, {"$set": {f"seat_inventory.{booking.class_type}": remaining}})
            shared_mem.wal_log.info(f"WAL [ROLLBACK]: tx_id={tx_id}")

    try:
        result = await db.bookings.insert_one(booking_record)
    except DuplicateKeyError:
        # Same payment submitted twice at once: the unique index stopped the 2nd ticket. Give its seats back.
        await release_seats()
        raise HTTPException(status_code=409, detail="Payment already used for another booking")

    # The ticket exists, so now take the money. If capture fails, undo the ticket; the hold auto-refunds.
    if payment["status"] == "authorized":
        try:
            await asyncio.to_thread(rzp_client.payment.capture, booking.razorpay_payment_id,
                                    int(payment["amount"]), {"currency": payment.get("currency", "INR")})
        except Exception:
            await db.bookings.delete_one({"_id": result.inserted_id})
            await release_seats()
            raise HTTPException(status_code=502, detail="Payment could not be completed. You have not been charged; the amount on hold will be released automatically.")
    
    # Write WAL commit log if the seat reservation succeeded
    if success:
        shared_mem.wal_log.info(f"WAL [COMMIT]: tx_id={tx_id}")
    
    # Trigger Non-blocking Booking Confirmation Email + PDF ERS Attachment via BackgroundTasks
    if account_email:
        background_tasks.add_task(trigger_email, "BOOKING", account_email, {
            "user_name": booking.user_name or "Valued Passenger",
            "pnr": pnr,
            "train_number": booking.train_number,
            "train_name": booking.train_name,
            "from_stn": booking.from_stn,
            "to_stn": booking.to_stn,
            "departure": booking.departure,
            "arrival": booking.arrival,
            "travel_date": booking.travel_date,
            "class_type": booking.class_type,
            "status": status,
            "wl_position": wl_position if status == "WL" else 0,
            "total_fare": recalculated_fare,
            "razorpay_payment_id": booking.razorpay_payment_id,
            "passengers": assigned_passengers,
        })

    return {
        "booking_id": str(result.inserted_id),
        "booking": {
            **booking_record,
            "_id": str(result.inserted_id)
        },
        "message": "Booking successful" if status == "CNF" else "Added to Waitlist"
    }

@app.post("/register_user")
@limiter.limit("5/minute")
async def register_user(request: Request, background_tasks: BackgroundTasks, user: UserRequest, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    # Upsert user record into the 'users' collection
    result = await db.users.update_one(
        {"user_id": user_id},
        {"$set": {
            "email": user.email,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "profile_pic": user.image_url,
        }},
        upsert=True
    )
    
    if result.upserted_id:
        background_tasks.add_task(trigger_email, "WELCOME", user.email, {
            "user_name": user.first_name or "Passenger"
        })
        
    return {"message": "User details synced to database"}

@app.get("/saved_passengers")
@limiter.limit("20/minute")
async def get_saved_passengers(request: Request, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    user_doc = await db.users.find_one({"user_id": user_id}, {"saved_passengers": 1, "_id": 0})
    passengers = (user_doc or {}).get("saved_passengers", [])
    return {"passengers": passengers}

@app.post("/saved_passengers")
@limiter.limit("20/minute")
async def save_passenger(request: Request, passenger: SavedPassengerRequest, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    # Clean the name: strip leading/trailing spaces
    clean_name = passenger.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Passenger name cannot be empty")
    
    # Replace any saved passenger with the same name.
    await db.users.update_one(
        {"user_id": user_id},
        {"$pull": {"saved_passengers": {"name": clean_name}}}
    )
    
    # Push the new/updated passenger details
    new_pax = {
        "name": clean_name,
        "age": passenger.age,
        "gender": passenger.gender
    }
    
    await db.users.update_one(
        {"user_id": user_id},
        {"$push": {"saved_passengers": new_pax}},
        upsert=True
    )
    return {"message": "Passenger details saved successfully", "passenger": new_pax}

@app.delete("/saved_passengers/{name}")
@limiter.limit("20/minute")
async def delete_saved_passenger(request: Request, name: str, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    result = await db.users.update_one(
        {"user_id": user_id},
        {"$pull": {"saved_passengers": {"name": name}}}
    )
    if result.modified_count == 0:
        raise HTTPException(status_code=404, detail="Passenger not found in saved list")
    return {"message": "Passenger deleted successfully"}

@app.get("/my_bookings")
@limiter.limit("20/minute")
async def get_my_bookings(request: Request, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    # Fetch all bookings for the authenticated user
    cursor = db.bookings.find({"user_id": user_id})
    bookings = await cursor.to_list(length=100)
    
    # Collect train numbers for bookings missing duration fields (legacy records)
    missing_duration = [b["train_number"] for b in bookings if b.get("duration_h") is None]
    train_duration_map = {}
    if missing_duration:
        train_cursor = db.trains.find(
            {"number": {"$in": missing_duration}},
            {"number": 1, "duration_h": 1, "duration_m": 1, "_id": 0}
        )
        trains = await train_cursor.to_list(length=200)
        train_duration_map = {t["number"]: t for t in trains}
    
    # Convert ObjectId to string and backfill duration for legacy bookings
    for b in bookings:
        b["_id"] = str(b["_id"])
        if b.get("duration_h") is None and b["train_number"] in train_duration_map:
            t = train_duration_map[b["train_number"]]
            b["duration_h"] = t.get("duration_h")
            b["duration_m"] = t.get("duration_m")
        
    return {"bookings": bookings}

@app.get("/events")
async def live_events(request: Request, user_token: dict = Depends(verify_token)):
    """Server-Sent Events: only the signed-in user's own alerts (waitlist upgrades, delay swaps)."""
    user_id = user_token.get("sub")
    q = live_alerts.subscribe(user_id)

    async def stream():
        try:
            while not await request.is_disconnected():
                try:
                    yield f"data: {json.dumps(await asyncio.wait_for(q.get(), 15))}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"  # keeps proxies from closing an idle stream
        finally:
            live_alerts.unsubscribe(user_id, q)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

# --- Payment Routes ---

@app.post("/payment_order")
@limiter.limit("10/minute")
async def create_payment_order(request: Request, order_req: PaymentOrderRequest, user_token: dict = Depends(verify_token)):
    """
    Step 1: Create a Razorpay Order
    """
    try:
        # Amount is multiplied by 100 to convert to Paisa (Razorpay requirement)
        data = {
            "amount": order_req.amount * 100,
            "currency": order_req.currency,
            "receipt": f"receipt_{random.randint(1000, 9999)}",
            # Manual capture: /book_tkt takes the money only after the ticket exists.
            # Anything never captured (booking failed, tab closed) is auto-refunded by Razorpay.
            "payment_capture": 0
        }
        order = rzp_client.order.create(data=data)
        return order
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Razorpay Order Error: {str(e)}")

@app.post("/cancel_tkt")
@limiter.limit("5/minute")
async def cancel_ticket(request: Request, cancel_req: CancelRequest, background_tasks: BackgroundTasks, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    
    booking = await db.bookings.find_one({"_id": oid(cancel_req.booking_id), "user_id": user_token.get("sub")})
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
        
    if booking["status"] == "CANCELLED":
        return {"message": "Already cancelled"}
        
    # Determine who to cancel
    pax_to_cancel = cancel_req.passenger_names
    current_passengers = booking.get("passengers", [])
    original_passengers = copy.deepcopy(current_passengers)
    
    # If no specific names, cancel ALL currently active passengers
    if not pax_to_cancel:
        pax_to_cancel = [p["name"] for p in current_passengers if p["status"] != "CAN"]

    if not pax_to_cancel:
        return {"message": "No active passengers to cancel."}

    num_cancelled_now = 0
    new_pax_list = []
    for p in current_passengers:
        if p["name"] in pax_to_cancel and p["status"] != "CAN":
            p["status"] = "CAN"
            num_cancelled_now += 1
        new_pax_list.append(p)

    # Calculate overall booking status
    all_cancelled = all(p["status"] == "CAN" for p in new_pax_list)
    final_status = "CANCELLED" if all_cancelled else booking["status"]

    # Update Database
    # Compare-and-set: a double click / parallel cancel finds the passengers already changed and stops,
    # so seats are released exactly once.
    updated = await db.bookings.update_one(
        {"_id": booking["_id"], "status": booking["status"], "passengers": original_passengers},
        {"$set": {"status": final_status, "passengers": new_pax_list}}
    )
    if updated.modified_count == 0:
        raise HTTPException(status_code=409, detail="Booking was just changed. Refresh and try again.")
    
    # Release seats ONLY if the original booking was CNF (actually occupied a seat)
    if booking["status"] == "CNF" and num_cancelled_now > 0:
        # 1. Update Shared Memory (Release N seats)
        new_count = shared_mem.update_seats(booking["train_number"], booking["class_type"], num_cancelled_now)
        
        # 2. Sync to MongoDB
        await db.trains.update_one(
            {"number": booking["train_number"]},
            {"$set": {f"seat_inventory.{booking['class_type']}": new_count}}
        )
        
        # 3. Trigger Autonomy Engine for each seat released
        for _ in range(num_cancelled_now):
            background_tasks.add_task(live_alerts.handle_waitlist_upgrade, db, booking["train_number"], booking["class_type"])
            
    # Calculate refund and cancellation details
    original_fare = booking.get("total_fare", 0)
    # Flat fee of ₹120 per cancelled passenger
    flat_fee_per_passenger = 120
    cancellation_fee = flat_fee_per_passenger * num_cancelled_now
    refund_amount = max(0, original_fare - cancellation_fee) if final_status == "CANCELLED" else (original_fare // len(current_passengers)) * num_cancelled_now - cancellation_fee
    refund_amount = max(0, refund_amount)
    
    # Trigger Non-blocking Cancellation & Refund Notification via BackgroundTasks
    background_tasks.add_task(trigger_email, "CANCEL", booking.get("user_email", "passenger@railyn.co"), {
        "user_name": booking.get("user_name", "Valued Passenger"),
        "pnr": booking.get("pnr"),
        "train_number": booking.get("train_number"),
        "train_name": booking.get("train_name"),
        "travel_date": booking.get("travel_date"),
        "class_type": booking.get("class_type"),
        "cancelled_passengers": pax_to_cancel,
        "original_fare": original_fare,
        "cancellation_fee": cancellation_fee,
        "refund_amount": refund_amount,
        "razorpay_payment_id": booking.get("razorpay_payment_id") or booking.get("original_payment_id") or "Wallet Checkout"
    })

    return {"message": f"Successfully cancelled {num_cancelled_now} passenger(s)."}

@app.post("/simulate/delay")
@limiter.limit("5/minute")
async def simulate_delay(request: Request, delay_req: DelayRequest, background_tasks: BackgroundTasks, user_token: dict = Depends(verify_token)):
    if user_token.get("sub") not in ADMIN_USER_IDS:
        raise HTTPException(status_code=403, detail="Admins only")
    db = request.app.state.db
    delay_event = {
        "train_number": delay_req.train_number,
        "delay_hours": delay_req.delay_hours
    }
    # Directly trigger the Autonomy Engine to find reroutes via BackgroundTasks
    background_tasks.add_task(live_alerts.handle_delay, db, delay_event)
    return {"message": f"Delay of {delay_req.delay_hours} hrs registered for train {delay_req.train_number}. Autonomy Engine taking over."}

@app.post("/swap_tkt")
@limiter.limit("5/minute")
async def swap_ticket(request: Request, swap_req: SwapRequest, background_tasks: BackgroundTasks, user_token: dict = Depends(verify_token)):
    db = request.app.state.db
    user_id = user_token.get("sub")
    
    old_booking = await db.bookings.find_one({"_id": oid(swap_req.old_booking_id), "user_id": user_id})
    if not old_booking:
        raise HTTPException(status_code=404, detail="Booking not found")
        
    if old_booking["status"] == "CANCELLED_SWAPPED":
        return {"message": "Already swapped"}

    # Fetch new train
    new_train = await db.trains.find_one({"number": swap_req.new_train_number})
    if not new_train:
        raise HTTPException(status_code=404, detail="New train not found")

    num_pax = len([p for p in old_booking["passengers"] if p["status"] != "CAN"])
    if num_pax == 0:
        raise HTTPException(status_code=400, detail="No active passengers to swap")

    # Claim the old booking exactly once (a second, parallel swap matches nothing and stops).
    claimed = await db.bookings.update_one(
        {"_id": old_booking["_id"], "status": old_booking["status"], "passengers": old_booking["passengers"]},
        {"$set": {"status": "CANCELLED_SWAPPED"}}
    )
    if claimed.modified_count == 0:
        raise HTTPException(status_code=409, detail="Booking was just changed. Refresh and try again.")

    # Check-and-take new seats in one locked step (same as /book_tkt), undo the claim if full.
    ok, new_new_count = shared_mem.reserve_seats_atomic(swap_req.new_train_number, old_booking["class_type"], num_pax)
    if not ok:
        await db.bookings.update_one({"_id": old_booking["_id"]}, {"$set": {"status": old_booking["status"]}})
        raise HTTPException(status_code=400, detail="Not enough seats in new train")

    if old_booking["status"] == "CNF":
        new_old_count = shared_mem.update_seats(old_booking["train_number"], old_booking["class_type"], num_pax)
        await db.trains.update_one({"number": old_booking["train_number"]}, {"$set": {f"seat_inventory.{old_booking['class_type']}": new_old_count}})

    # Sync new train's count
    await db.trains.update_one({"number": swap_req.new_train_number}, {"$set": {f"seat_inventory.{old_booking['class_type']}": new_new_count}})
    
    # Create new booking record (copying passengers)
    new_passengers = []
    coach_prefix = COACH_PREFIX.get(old_booking["class_type"], "S")
    coach = f"{coach_prefix}{random.randint(1, 3)}"
    start_seat = random.randint(1, 40)

    for i, p in enumerate(old_booking["passengers"]):
        if p["status"] != "CAN":
            new_passengers.append({
                **p,
                "coach": coach,
                "seat": start_seat + i,
                "status": "CNF"
            })
        else:
            new_passengers.append(p)

    new_booking = {
        **old_booking,
        "_id": None, # Let MongoDB generate a new ID
        "train_number": swap_req.new_train_number,
        "train_name": new_train["name"],
        "status": "CNF",
        "passengers": new_passengers,
        "pnr": new_pnr(),
        "created_at": datetime.now(),
        "swapped_from": str(old_booking["_id"])
    }
    del new_booking["_id"] # Ensure it's not present
    # The payment stays on the original booking (unique index); the swap only references it.
    new_booking["original_payment_id"] = new_booking.pop("razorpay_payment_id", None)
    
    res = await db.bookings.insert_one(new_booking)
    
    # Trigger Non-blocking Swap Alert Notification via BackgroundTasks
    background_tasks.add_task(trigger_email, "SWAP", old_booking.get("user_email", "passenger@railyn.co"), {
        "user_name": old_booking.get("user_name", "Valued Passenger"),
        "old_pnr": old_booking.get("pnr"),
        "old_train_number": old_booking.get("train_number"),
        "old_train_name": old_booking.get("train_name"),
        "new_pnr": new_booking.get("pnr"),
        "new_train_number": swap_req.new_train_number,
        "new_train_name": new_train["name"],
        "from_stn": old_booking.get("from_stn"),
        "to_stn": old_booking.get("to_stn"),
        "travel_date": old_booking.get("travel_date"),
        "class_type": old_booking.get("class_type"),
        "passengers": [
            {"name": p["name"], "coach": p.get("coach"), "seat": p.get("seat")}
            for p in new_passengers if p["status"] != "CAN"
        ]
    })

    return {"message": "Successfully swapped train!", "new_booking_id": str(res.inserted_id)}

# ─── Ticket QR (signed) ───────────────────────────────────────────────────────

class QrVerifyRequest(BaseModel):
    data: str = Field(max_length=1000)

@app.get("/qr/{pnr}")
@limiter.limit("30/minute")
async def generate_qr(request: Request, pnr: str, user_token: dict = Depends(verify_token)):
    """QR built from the stored booking (never from client input) and signed, so it can't be forged."""
    b = await request.app.state.db.bookings.find_one({"pnr": pnr, "user_id": user_token.get("sub")})
    if not b:
        raise HTTPException(status_code=404, detail="Booking not found")
    pax = b.get("passengers") or [{}]
    payload = ticket_qr.build(pnr, pax[0].get("name"), len(pax), b.get("train_number"), b.get("from_stn"),
                              b.get("to_stn"), b.get("travel_date"), b.get("class_type"), pax[0].get("coach"), pax[0].get("seat"))
    return {"qr_data": ticket_qr.png_data_url(payload)}

@app.post("/verify_qr")
@limiter.limit("30/minute")
async def verify_qr(request: Request, req: QrVerifyRequest):
    """For a scanner: is this QR genuine, and is the ticket still valid right now?"""
    pnr = ticket_qr.verify(req.data)
    if not pnr:
        return {"valid": False, "reason": "Not issued by Railyn (signature mismatch)"}
    b = await request.app.state.db.bookings.find_one({"pnr": pnr}, {"_id": 0, "status": 1, "train_number": 1, "travel_date": 1, "passengers": 1})
    if not b:
        return {"valid": False, "reason": "Booking no longer exists"}
    active = [p for p in b.get("passengers", []) if p.get("status") != "CAN"]
    status = b.get("status")
    ok = bool(active) and not str(status).startswith("CANCELLED")
    return {"valid": ok, "reason": None if ok else "Ticket cancelled", "pnr": pnr, "status": status,
            "train_number": b.get("train_number"), "travel_date": b.get("travel_date"), "active_passengers": len(active)}


# ─── PNR Search ───────────────────────────────────────────────────────────────

@app.get("/pnr_status/{pnr}")
@limiter.limit("30/minute")
async def get_pnr_status(request: Request, pnr: str, user_token: Optional[dict] = Depends(verify_token_optional)):
    db = request.app.state.db
    booking = await db.bookings.find_one({"pnr": pnr}, {"_id": 0})
    if not booking:
        raise HTTPException(status_code=404, detail="PNR not found or invalid")
    
    # If authenticated user is the owner, return the full booking details
    user_id = user_token.get("sub") if user_token else None
    if user_id and booking.get("user_id") == user_id:
        return {"booking": booking}
        
    # Mask passenger details for public verification to protect PII (GDPR/IRCTC standard compliance)
    masked_passengers = []
    for i, p in enumerate(booking.get("passengers", [])):
        masked_name = f"Passenger {i + 1}"
            
        masked_passengers.append({
            "name": masked_name,
            "coach": p.get("coach"),
            "seat": p.get("seat"),
            "status": p.get("status")
        })
        
    safe_booking = {
        "pnr": booking.get("pnr"),
        "train_number": booking.get("train_number"),
        "train_name": booking.get("train_name"),
        "from_stn": booking.get("from_stn"),
        "to_stn": booking.get("to_stn"),
        "departure": booking.get("departure"),
        "arrival": booking.get("arrival"),
        "travel_date": booking.get("travel_date"),
        "class_type": booking.get("class_type"),
        "status": booking.get("status"),
        "passengers": masked_passengers
    }
    return {"booking": safe_booking}

# ─── Train Vacancy Chart ───────────────────────────────────────────────────────

@app.get("/train_chart/{train_id}")
async def get_train_chart(request: Request, train_id: str, date: Optional[str] = None):    
    db = request.app.state.db
    # If no date is provided, use today's date in YYYY-MM-DD format
    if not date:
        date = datetime.now().strftime("%Y-%m-%d")

    # The trains collection stores number as 'number' and name as 'name'
    # Support searching by train number OR by train name (regex)
    query = {"$or": [{"number": train_id}, {"name": {"$regex": train_id, "$options": "i"}}]}
    train = await db.trains.find_one(query, {"_id": 0})
    
    if not train:
        raise HTTPException(status_code=404, detail="Train not found")
        
    coaches = []
    inventory = train.get("seat_inventory", {})
    train_number = train.get("number", "")
    train_name = train.get("name", "")

    # Sync with live shared memory counts
    for cls in list(inventory.keys()):
        count = shared_mem.get_seats(train_number, cls)
        if count is not None:
            inventory[cls] = count

    # Fetch all active bookings for this train on this SPECIFIC DATE
    bookings_cursor = db.bookings.find({
        "train_number": train_number, 
        "travel_date": date,
        "status": "CNF"
    })
    bookings = await bookings_cursor.to_list(length=1000)
    
    occupied_seats = set()
    for b in bookings:
        for p in b.get("passengers", []):
            if p.get("status") == "CNF" and p.get("coach") and p.get("seat"):
                occupied_seats.add(f"{p['coach']}_{p['seat']}")
    
    for cls, count in inventory.items():
        if count <= 0:
            continue
            
        prefix = COACH_PREFIX.get(cls, "GS")
        num_coaches = 3 if cls in ["Sleeper", "3AC"] else 1
        
        for i in range(1, num_coaches + 1):
            coach_id = f"{prefix}{i}"
            
            max_seats = {"2AC": 48, "1AC": 24}.get(cls, 72)
            
            # Simulated inventory per coach (for seats not explicitly booked)
            coach_inv = min(max_seats, count // num_coaches)
            
            seats = []
            for s in range(1, max_seats + 1):
                seat_key = f"{coach_id}_{s}"
                
                # Check if explicitly booked in DB
                if seat_key in occupied_seats:
                    is_occupied = True
                else:
                    # Deterministic occupancy for the rest to make it look realistic/full
                    seed = zlib.adler32(f"{train_number}{coach_id}{s}{date}".encode())
                    # Only simulate occupancy if total available is less than max
                    is_occupied = (seed % 100) > (coach_inv / max_seats * 100 + 5)

                # IRCTC Layout logic for 8-seat or 6-seat compartments
                if cls == "1AC":
                    berth_type = "LB" if s % 2 else "UB"
                else:
                    berth_type = BERTHS_6[s % 6] if cls == "2AC" else BERTHS_8[s % 8]

                seats.append({
                    "num": s,
                    "type": berth_type,
                    "is_occupied": is_occupied
                })
                
            coaches.append({
                "coach": coach_id,
                "class_name": cls,
                "available": len([s for s in seats if not s["is_occupied"]]),
                "seats": seats
            })
            
    return {
        "train": train_name,
        "train_number": train_number,
        "date": date,
        "coaches": sorted(coaches, key=lambda x: x['coach'])
    }
