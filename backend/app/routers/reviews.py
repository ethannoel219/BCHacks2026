"""Shared road reviews.

GET  /segments/{object_id}/reviews
POST /segments/{object_id}/reviews
     { rating: 1-5, comment, author, reviewer_token }
POST /segments/{object_id}/reviews/{review_id}/confirm
     { reviewer_token }
POST /segments/{object_id}/reviews/{review_id}/flag
     { reviewer_token }

No login. The reviewer is an anonymous token the browser generates once
and stores in localStorage. One review per (road, token) — posting again
edits the existing one. A review can be confirmed once per token, and
cannot be confirmed by its own author. Two flags hide a review.
"""
from typing import Any

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..database import get_pool

router = APIRouter(prefix="/segments", tags=["reviews"])


class ReviewIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=500)
    author: str = Field(default="", max_length=50)
    reviewer_token: str = Field(min_length=1, max_length=100)


class TokenIn(BaseModel):
    reviewer_token: str = Field(min_length=1, max_length=100)


def _clean(text: str) -> str:
    return " ".join(str(text or "").split())


def _row(r: asyncpg.Record, token: str | None) -> dict[str, Any]:
    return {
        "id": str(r["id"]),
        "road_id": str(r["object_id"]),
        "rating": r["rating"],
        "comment": r["comment"] or "",
        "author": r["author"] or "Anonymous",
        "created_at": r["created_at"].isoformat() if r["created_at"] else None,
        "confirm_count": r["confirm_count"],
        "flag_count": r["flag_count"],
        "mine": bool(token) and token == r["reviewer_token"],
        "confirmed_by_me": bool(r["confirmed_by_me"]),
        "flagged_by_me": bool(r["flagged_by_me"]),
    }


@router.get("/{object_id}/reviews")
async def list_reviews(
    object_id: int,
    reviewer_token: str | None = None,
    pool: asyncpg.Pool = Depends(get_pool),
) -> dict[str, Any]:
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT r.*, 
                   EXISTS (SELECT 1 FROM public.review_confirmations c
                           WHERE c.review_id = r.id AND c.confirmer_token = $2) AS confirmed_by_me,
                   EXISTS (SELECT 1 FROM public.review_flags f
                           WHERE f.review_id = r.id AND f.flagger_token = $2) AS flagged_by_me
            FROM public.road_reviews r
            WHERE r.object_id = $1 AND NOT r.hidden
            ORDER BY r.created_at DESC
            """,
            object_id,
            reviewer_token or "",
        )
    reviews = [_row(r, reviewer_token) for r in rows]
    avg = round(sum(r["rating"] for r in reviews) / len(reviews), 1) if reviews else None
    return {
        "object_id": object_id,
        "avg_rating": avg,
        "review_count": len(reviews),
        "reviews": reviews,
    }


@router.post("/{object_id}/reviews")
async def post_review(
    object_id: int,
    body: ReviewIn,
    pool: asyncpg.Pool = Depends(get_pool),
) -> dict[str, Any]:
    token = _clean(body.reviewer_token)
    if not token:
        raise HTTPException(status_code=400, detail="reviewer_token is required")
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            INSERT INTO public.road_reviews
                (object_id, reviewer_token, rating, comment, author)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (object_id, reviewer_token) DO UPDATE
                SET rating = EXCLUDED.rating,
                    comment = EXCLUDED.comment,
                    author = EXCLUDED.author,
                    updated_at = now()
            RETURNING *, FALSE AS confirmed_by_me, FALSE AS flagged_by_me
            """,
            object_id,
            token,
            body.rating,
            _clean(body.comment),
            _clean(body.author) or "Anonymous",
        )
    return _row(row, token)


@router.post("/{object_id}/reviews/{review_id}/confirm")
async def confirm_review(
    object_id: int,
    review_id: int,
    body: TokenIn,
    pool: asyncpg.Pool = Depends(get_pool),
) -> dict[str, Any]:
    return await _vote(object_id, review_id, body, pool, "confirm")


@router.post("/{object_id}/reviews/{review_id}/flag")
async def flag_review(
    object_id: int,
    review_id: int,
    body: TokenIn,
    pool: asyncpg.Pool = Depends(get_pool),
) -> dict[str, Any]:
    return await _vote(object_id, review_id, body, pool, "flag")


async def _vote(
    object_id: int,
    review_id: int,
    body: TokenIn,
    pool: asyncpg.Pool,
    kind: str,
) -> dict[str, Any]:
    token = _clean(body.reviewer_token)
    if not token:
        raise HTTPException(status_code=400, detail="reviewer_token is required")
    table = "review_confirmations" if kind == "confirm" else "review_flags"
    who = "confirmer_token" if kind == "confirm" else "flagger_token"
    count_col = "confirm_count" if kind == "confirm" else "flag_count"
    async with pool.acquire() as conn:
        async with conn.transaction():
            review = await conn.fetchrow(
                "SELECT id, reviewer_token, confirm_count, flag_count, hidden "
                "FROM public.road_reviews WHERE id = $1 AND object_id = $2",
                review_id,
                object_id,
            )
            if review is None:
                raise HTTPException(status_code=404, detail="review not found")
            if kind == "confirm" and review["reviewer_token"] == token:
                raise HTTPException(status_code=400, detail="cannot confirm your own review")
            inserted = await conn.fetchval(
                f"INSERT INTO public.{table} (review_id, {who}) VALUES ($1, $2) "
                "ON CONFLICT DO NOTHING RETURNING 1",
                review_id,
                token,
            )
            if inserted:
                row = await conn.fetchrow(
                    f"UPDATE public.road_reviews SET {count_col} = {count_col} + 1, "
                    "hidden = CASE WHEN $2 = 'flag' AND flag_count + 1 >= 2 THEN TRUE ELSE hidden END "
                    "WHERE id = $1 RETURNING confirm_count, flag_count, hidden",
                    review_id,
                    kind,
                )
                return {
                    "review_id": str(review_id),
                    "confirm_count": row["confirm_count"],
                    "flag_count": row["flag_count"],
                    "hidden": row["hidden"],
                }
            return {
                "review_id": str(review_id),
                "confirm_count": review["confirm_count"],
                "flag_count": review["flag_count"],
                "hidden": review["hidden"],
            }
