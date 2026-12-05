"""Signed ticket QR payloads, shared by app.py (website) and mailer.py (emails).

Payload stays human-readable ("RAILYN|PNR:...|...") with "|SIG:<hmac>" appended.
Anyone can read a QR, but only the server can produce a valid SIG, so an edited
or hand-made QR fails verification.
"""
import base64
import hashlib
import hmac
import io
import os

import qrcode

_SEP = "|SIG:"


def _key() -> bytes:
    # Derived from the Clerk secret (domain-separated) so there's no extra env var to forget.
    secret = os.getenv("CLERK_SECRET_KEY")
    if not secret:
        raise RuntimeError("CLERK_SECRET_KEY is required to sign ticket QR codes")
    return hashlib.sha256(b"railyn-ticket-qr|" + secret.encode()).digest()


def _mac(body: str) -> str:
    return hmac.new(_key(), body.encode(), hashlib.sha256).hexdigest()[:32]  # 128 bits, keeps the QR small


def build(pnr, name, pax_count, train_no, from_stn, to_stn, date, class_type, coach, seat) -> str:
    pax = f"{name or 'N/A'}" + (f" + {pax_count - 1} others" if pax_count and pax_count > 1 else "")
    body = (f"RAILYN|PNR:{pnr}|PSGR:{pax}|TRAIN:{train_no or 'N/A'}|FROM:{from_stn or 'N/A'}|"
            f"TO:{to_stn or 'N/A'}|DATE:{date or 'N/A'}|CLS:{class_type or 'N/A'}|SEAT:{coach or 'N/A'}-{seat or 'N/A'}")
    return body + _SEP + _mac(body)


def verify(data: str):
    """Returns the PNR if the payload is untouched and server-made, else None."""
    body, sep, sig = (data or "").rpartition(_SEP)
    if not sep or not hmac.compare_digest(sig, _mac(body)):
        return None
    fields = dict(part.split(":", 1) for part in body.split("|")[1:] if ":" in part)
    return fields.get("PNR")


def png_data_url(payload: str, box_size: int = 10) -> str:
    qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_H, box_size=box_size, border=4)
    qr.add_data(payload)
    qr.make(fit=True)
    buf = io.BytesIO()
    qr.make_image(fill_color="black", back_color="white").save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
