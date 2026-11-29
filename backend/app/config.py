"""Settings, read once from environment variables (and the .env file next to /app)."""
import os
import re
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")


def _clean_url(url: str) -> str:
    # asyncpg accepts only postgresql:// or postgres://, so drop any "+driver" suffix
    # (e.g. postgresql+psycopg:// from SQLAlchemy-style URLs).
    return re.sub(r"^postgres(?:ql)?\+\w+://", "postgresql://", url)


DATABASE_URL = _clean_url(os.environ["DATABASE_URL"])
DB_POOL_MAX = int(os.getenv("DB_POOL_MAX", "5"))

# Origins allowed to call the API from a browser (comma-separated). Set to your real domain in production.
CORS_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:3000,http://localhost:5173,http://localhost:5500",
    ).split(",")
    if o.strip()
]

# When 1, database error details are returned in responses. Development only.
API_DEBUG = os.getenv("API_DEBUG") == "1"