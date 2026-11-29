"""App entry point.

Run from the backend/ folder:  uvicorn app.main:app --reload
Docs: http://localhost:8000/docs
"""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import config
from .database import create_pool
from .routers import reviews, segments, routing


@asynccontextmanager
async def lifespan(app: FastAPI):
    # One connection pool for the whole app, created at startup and closed at shutdown.
    app.state.pool = await create_pool()
    try:
        yield
    finally:
        await app.state.pool.close()


app = FastAPI(title="Road segments API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.CORS_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

app.include_router(segments.router)
app.include_router(routing.router)
app.include_router(reviews.router)