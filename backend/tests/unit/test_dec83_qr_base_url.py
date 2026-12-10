"""DEC-83: the address printed in every QR code is scheme + host (+ path) only, so a scanned
code always opens the public registration page (`<base>/?r=<code>`, DEC-84), never the portal
login."""

import pytest

from app.modules.product_registration.service import clean_base_url, qr_url


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://rms.example.com", "https://rms.example.com"),
        ("https://rms.example.com/", "https://rms.example.com"),
        ("https://rms.example.com/#/", "https://rms.example.com"),
        ("https://rms.example.com/#/login", "https://rms.example.com"),
        ("https://rms.example.com/app/?x=1", "https://rms.example.com/app"),
        (" http://localhost:5173 ", "http://localhost:5173"),
    ],
)
def test_clean_base_url(raw: str, expected: str) -> None:
    assert clean_base_url(raw) == expected
    assert qr_url(clean_base_url(raw), "ABCDEFGHJKMN") == f"{expected}/?r=ABCDEFGHJKMN"
