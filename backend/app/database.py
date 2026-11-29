"""Postgres (Supabase) connection pool."""
import asyncpg
from fastapi import Request

from . import config


async def create_pool() -> asyncpg.Pool:
    return await asyncpg.create_pool(
        config.DATABASE_URL,
        min_size=1,
        max_size=config.DB_POOL_MAX,
        ssl="require",
        statement_cache_size=0,  # needed for Supabase's transaction pooler (port 6543); harmless otherwise
        command_timeout=30,
    )


def get_pool(request: Request) -> asyncpg.Pool:
    """FastAPI dependency: use as `pool: asyncpg.Pool = Depends(get_pool)` in a route."""
    return request.app.state.pool
