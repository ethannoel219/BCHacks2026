/**
 * Shared road reviews, stored in the backend (Supabase).
 *
 * No login. Each browser gets one anonymous reviewer token, saved in
 * localStorage. The backend allows one review per (road, token) —
 * posting again edits your existing review. Confirm and flag are
 * one per (review, token), and two flags hide a review.
 */
import { API_BASE_URL } from "@/lib/roads";

export type Review = {
  id: string;
  road_id: string;
  rating: number; // 1-5
  comment: string;
  author: string;
  created_at: string; // ISO timestamp
  confirm_count: number;
  flag_count: number;
  mine: boolean;
  confirmed_by_me: boolean;
  flagged_by_me: boolean;
};

export type ReviewSummary = { avg_rating: number | null; review_count: number; reviews: Review[] };

const TOKEN_KEY = "rerouted.reviewer_token";

export function getReviewerToken(): string {
  try {
    let token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      token = crypto.randomUUID();
      localStorage.setItem(TOKEN_KEY, token);
    }
    return token;
  } catch {
    return crypto.randomUUID();
  }
}

async function call(path: string, init?: RequestInit): Promise<unknown> {
  if (!API_BASE_URL) throw new Error("Road data isn't connected yet.");
  const res = await fetch(`${API_BASE_URL}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) throw new Error(`Reviews request failed (${res.status})`);
  return res.json();
}

export async function getReviews(roadId: string): Promise<ReviewSummary> {
  try {
    const token = getReviewerToken();
    const data = (await call(
      `/segments/${encodeURIComponent(roadId)}/reviews?reviewer_token=${encodeURIComponent(token)}`,
    )) as ReviewSummary;
    return data;
  } catch {
    return { avg_rating: null, review_count: 0, reviews: [] };
  }
}

export async function postReview(
  roadId: string,
  input: { rating: number; comment: string; author: string },
): Promise<Review> {
  const data = (await call(`/segments/${encodeURIComponent(roadId)}/reviews`, {
    method: "POST",
    body: JSON.stringify({
      rating: input.rating,
      comment: input.comment.trim(),
      author: input.author.trim() || "Anonymous",
      reviewer_token: getReviewerToken(),
    }),
  })) as Review;
  return data;
}

export async function confirmReview(roadId: string, reviewId: string): Promise<void> {
  await call(`/segments/${encodeURIComponent(roadId)}/reviews/${encodeURIComponent(reviewId)}/confirm`, {
    method: "POST",
    body: JSON.stringify({ reviewer_token: getReviewerToken() }),
  });
}

export async function flagReview(roadId: string, reviewId: string): Promise<void> {
  await call(`/segments/${encodeURIComponent(roadId)}/reviews/${encodeURIComponent(reviewId)}/flag`, {
    method: "POST",
    body: JSON.stringify({ reviewer_token: getReviewerToken() }),
  });
}
