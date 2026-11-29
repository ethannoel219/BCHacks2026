/**
 * Road reviews.
 *
 * TEMPORARY: the backend has no review endpoints yet, so reviews are saved in this
 * browser only (localStorage). When the backend adds e.g.
 *   GET  /segments/{object_id}/reviews
 *   POST /segments/{object_id}/reviews   { rating, comment, author }
 * replace the bodies of getReviews/postReview with fetch calls; nothing else changes.
 */

export type Review = {
  id: string;
  road_id: string;
  rating: number; // 1-5
  comment: string;
  author: string;
  created_at: string; // ISO timestamp
};

export type ReviewSummary = { avg_rating: number | null; review_count: number; reviews: Review[] };

const KEY = "rerouted.reviews.v1";

function readAll(): Record<string, Review[]> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Review[]>;
  } catch {
    return {};
  }
}

function summarize(reviews: Review[]): ReviewSummary {
  const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : null;
  return { avg_rating: avg, review_count: reviews.length, reviews };
}

export async function getReviews(roadId: string): Promise<ReviewSummary> {
  return summarize(readAll()[roadId] ?? []);
}

export async function postReview(
  roadId: string,
  input: { rating: number; comment: string; author: string },
): Promise<Review> {
  const review: Review = {
    id: crypto.randomUUID(),
    road_id: roadId,
    rating: input.rating,
    comment: input.comment,
    author: input.author || "Anonymous",
    created_at: new Date().toISOString(),
  };
  const all = readAll();
  all[roadId] = [review, ...(all[roadId] ?? [])];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage blocked (private mode etc.): the review just won't persist.
  }
  return review;
}
