-- Shared road reviews. Run once against the Supabase database, e.g.
--   psql "$DATABASE_URL" -f backend/migrations/001_reviews.sql
-- or with the asyncpg helper in backend/app/database.py.
-- No login: a reviewer is an anonymous token stored in the browser
-- (localStorage). One review per (road, token); posting again edits it.
-- Confirmations and flags are one per (review, token).

CREATE TABLE IF NOT EXISTS public.road_reviews (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    object_id BIGINT NOT NULL,
    reviewer_token TEXT NOT NULL,
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT 'Anonymous',
    confirm_count INT NOT NULL DEFAULT 0,
    flag_count INT NOT NULL DEFAULT 0,
    hidden BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (object_id, reviewer_token)
);
CREATE INDEX IF NOT EXISTS idx_road_reviews_object ON public.road_reviews (object_id);

CREATE TABLE IF NOT EXISTS public.review_confirmations (
    review_id BIGINT NOT NULL REFERENCES public.road_reviews (id) ON DELETE CASCADE,
    confirmer_token TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (review_id, confirmer_token)
);

CREATE TABLE IF NOT EXISTS public.review_flags (
    review_id BIGINT NOT NULL REFERENCES public.road_reviews (id) ON DELETE CASCADE,
    flagger_token TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (review_id, flagger_token)
);
