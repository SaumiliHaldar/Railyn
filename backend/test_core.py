"""Core safety checks for Railyn's booking path. No extra deps.

Run:  ./venv/Scripts/python.exe test_core.py      (also works under pytest)
The DB test uses a throwaway `railyn_test` database and drops it; it's skipped without MONGO_URI.
"""
import asyncio
import hashlib
import hmac
import os
import threading

import numpy as np

import shared_mem


def _fresh_inventory(seats):
    shared_mem._train_to_idx = {"T1": 0}
    shared_mem._inventory_array = np.zeros((1, shared_mem.NUM_CLASSES), dtype=np.int32)
    shared_mem._inventory_array[0, shared_mem.CLASSES.index("Sleeper")] = seats


def test_seats_never_oversold_under_concurrency():
    # 10 seats, 50 people booking at the same instant -> exactly 10 tickets, never below zero.
    _fresh_inventory(10)
    wins = []
    def book():
        ok, _ = shared_mem.reserve_seats_atomic("T1", "Sleeper", 1)
        if ok:
            wins.append(1)
    threads = [threading.Thread(target=book) for _ in range(50)]
    for t in threads: t.start()
    for t in threads: t.join()
    assert len(wins) == 10, len(wins)
    assert shared_mem.get_seats("T1", "Sleeper") == 0


def test_group_booking_is_all_or_nothing():
    _fresh_inventory(3)
    ok, left = shared_mem.reserve_seats_atomic("T1", "Sleeper", 4)  # 4 people, 3 seats -> waitlist, keep the 3
    assert not ok and left == 3
    assert shared_mem.reserve_seats_atomic("T1", "Unknown", 1) == (False, 0)


def test_cancel_gives_seats_back():
    _fresh_inventory(5)
    shared_mem.reserve_seats_atomic("T1", "Sleeper", 2)
    assert shared_mem.update_seats("T1", "Sleeper", 2) == 5


def test_payment_signature_rejects_tampering():
    # Same check /book_tkt runs: HMAC-SHA256(order_id|payment_id, key_secret) must match.
    import razorpay
    secret = "test_secret"
    client = razorpay.Client(auth=("rzp_test_key", secret))
    good = hmac.new(secret.encode(), b"order_1|pay_1", hashlib.sha256).hexdigest()
    client.utility.verify_payment_signature(
        {"razorpay_order_id": "order_1", "razorpay_payment_id": "pay_1", "razorpay_signature": good})
    for tampered in ({"razorpay_payment_id": "pay_2"}, {"razorpay_signature": "0" * 64}):
        params = {"razorpay_order_id": "order_1", "razorpay_payment_id": "pay_1", "razorpay_signature": good, **tampered}
        try:
            client.utility.verify_payment_signature(params)
        except razorpay.errors.SignatureVerificationError:
            continue
        raise AssertionError(f"tampered payment accepted: {tampered}")


def test_one_payment_one_booking():
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
    if not os.getenv("MONGO_URI"):
        print("  skipped (no MONGO_URI)")
        return
    from motor.motor_asyncio import AsyncIOMotorClient
    from pymongo.errors import DuplicateKeyError
    from app import create_indexes

    async def run():
        client = AsyncIOMotorClient(os.getenv("MONGO_URI"))
        db = client["railyn_test"]
        try:
            await create_indexes(db)
            await db.bookings.insert_one({"pnr": "1", "razorpay_payment_id": "pay_X"})
            try:
                await db.bookings.insert_one({"pnr": "2", "razorpay_payment_id": "pay_X"})
                raise AssertionError("same payment created a second booking")
            except DuplicateKeyError:
                pass
            # Bookings without a payment id must not collide with each other.
            await db.bookings.insert_many([{"pnr": "3", "razorpay_payment_id": None}, {"pnr": "4", "razorpay_payment_id": None}])
            await db.users.insert_one({"user_id": "u1"})
            try:
                await db.users.insert_one({"user_id": "u1"})
                raise AssertionError("duplicate user row")
            except DuplicateKeyError:
                pass
        finally:
            await client.drop_database("railyn_test")
            client.close()

    asyncio.run(run())


def test_booking_input_limits():
    from pydantic import ValidationError
    from app import BookingRequest
    base = dict(train_number="1", train_name="X", from_stn="A", to_stn="B", departure="00:00",
                arrival="01:00", travel_date="2099-01-01", class_type="Sleeper")
    pax = {"name": "P", "age": 30}
    BookingRequest(**base, passengers=[pax] * 6)  # 6 is fine
    for bad in ([], [pax] * 7, [{"name": "P", "age": 0}], [{"name": "", "age": 30}]):
        try:
            BookingRequest(**base, passengers=bad)
        except ValidationError:
            continue
        raise AssertionError(f"accepted bad passengers: {bad}")


def test_bad_booking_id_is_404_not_500():
    from fastapi import HTTPException
    from app import oid
    try:
        oid("not-an-id")
    except HTTPException as e:
        assert e.status_code == 404
    else:
        raise AssertionError("malformed id accepted")


def test_double_cancel_applies_once():
    # The cancel/swap pattern: update only if passengers are unchanged. Two parallel clicks -> one wins.
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
    if not os.getenv("MONGO_URI"):
        print("  skipped (no MONGO_URI)")
        return
    from motor.motor_asyncio import AsyncIOMotorClient

    async def run():
        client = AsyncIOMotorClient(os.getenv("MONGO_URI"))
        db = client["railyn_test"]
        try:
            pax = [{"name": "A", "status": "CNF"}, {"name": "B", "status": "CNF"}]
            _id = (await db.bookings.insert_one({"status": "CNF", "passengers": pax})).inserted_id
            cancelled = [{"name": "A", "status": "CAN"}, {"name": "B", "status": "CAN"}]
            click = lambda: db.bookings.update_one({"_id": _id, "status": "CNF", "passengers": pax},
                                                   {"$set": {"status": "CANCELLED", "passengers": cancelled}})
            results = await asyncio.gather(*(click() for _ in range(5)))
            assert sum(r.modified_count for r in results) == 1
        finally:
            await client.drop_database("railyn_test")
            client.close()

    asyncio.run(run())


def test_ticket_qr_cannot_be_forged():
    os.environ.setdefault("CLERK_SECRET_KEY", "test")
    import ticket_qr
    real = ticket_qr.build("1234567890", "Asha", 2, "12345", "NDLS", "KGP", "2099-01-01", "Sleeper", "S1", 12)
    assert ticket_qr.verify(real) == "1234567890"
    edited = real.replace("SEAT:S1-12", "SEAT:H1-1")                     # upgrade yourself to 1AC
    handmade = real.rpartition("|SIG:")[0] + "|SIG:" + "0" * 32          # copy the format, guess the sig
    unsigned = real.rpartition("|SIG:")[0]                              # the old, unsigned QR format
    for fake in (edited, handmade, unsigned, "", "RAILYN|PNR:1"):
        assert ticket_qr.verify(fake) is None, fake


def test_live_alerts_reach_only_their_owner():
    import live_alerts
    async def run():
        mine, theirs = live_alerts.subscribe("u1"), live_alerts.subscribe("u2")
        live_alerts.push_notification("u1", "notify", {"title": "CNF"})
        assert mine.get_nowait() == {"kind": "notify", "title": "CNF"}
        assert theirs.empty()
        live_alerts.unsubscribe("u1", mine); live_alerts.unsubscribe("u2", theirs)
        live_alerts.push_notification("u1", "notify", {})  # nobody listening: no error
    asyncio.run(run())


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"PASS {name}")
