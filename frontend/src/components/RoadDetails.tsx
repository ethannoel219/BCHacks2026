"use client";

import { useEffect, useState } from "react";
import type { RoadFeature } from "@/lib/roads";
import { confirmReview, flagReview, getReviews, postReview, type ReviewSummary } from "@/lib/reviews";
import { OTHER_COLOR, STATUS_COLORS, STATUS_LABELS } from "@/lib/mapStyles";
import { Icon, fmtDistance } from "@/components/ui";

const titleCase = (s: string | null) => s?.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) ?? null;

function Stars({ value, size = 14 }: { value: number; size?: number }) {
  return (
    <span className="stars" aria-label={`${value.toFixed(1)} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => <Icon key={n} name="star" size={size} filled={n <= Math.round(value)} />)}
    </span>
  );
}

type Props = { road: RoadFeature; onBack?: () => void; onClose: () => void; onRouteHere?: () => void };

export default function RoadDetails({ road, onBack, onClose, onRouteHere }: Props) {
  const p = road.properties;
  const [reviews, setReviews] = useState<ReviewSummary | null>(null);
  const [writing, setWriting] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [author, setAuthor] = useState("");
  const [saving, setSaving] = useState(false);

  // The parent gives this component key={road_id}, so state starts fresh for each road.
  useEffect(() => {
    let cancelled = false;
    getReviews(p.road_id).then((r) => !cancelled && setReviews(r));
    return () => { cancelled = true; };
  }, [p.road_id]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!rating) return;
    setSaving(true);
    try {
      await postReview(p.road_id, { rating, comment: comment.trim(), author: author.trim() });
      setReviews(await getReviews(p.road_id));
      setRating(0);
      setComment("");
      setWriting(false);
    } finally {
      setSaving(false);
    }
  }

  async function vote(reviewId: string, kind: "confirm" | "flag") {
    try {
      if (kind === "confirm") await confirmReview(p.road_id, reviewId);
      else await flagReview(p.road_id, reviewId);
      setReviews(await getReviews(p.road_id));
    } catch {
      // Offline or already voted: the list just stays as it is.
    }
  }

  const status = String(p.status ?? "");
  const color = STATUS_COLORS[status] ?? OTHER_COLOR;
  const info: [string, string | null][] = [
    ["Permit holder", titleCase(p.client_name)],
    ["Permit type", p.file_type],
    ["Area", p.location],
  ];
  const more: [string, string | null][] = [
    ["District", p.district],
    ["Awarded", p.award_date],
    ["Retired", p.retirement_date],
    ["Expires", p.expiry_date],
    ["Permit ID", p.forest_file_id && `${p.forest_file_id} · section ${p.road_section_id ?? "?"}`],
  ];

  return (
    <div className="details">
      <div className="sheet-head">
        {onBack && (
          <button className="icon-btn" type="button" onClick={onBack} aria-label="Back to results">
            <Icon name="back" size={18} />
          </button>
        )}
        <h2>{p.name || "Unnamed road"}</h2>
        <button className="icon-btn" type="button" onClick={onClose} aria-label="Close">
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="meta">
        <span className="badge" style={{ "--c": color } as React.CSSProperties}>
          <span className="dot" style={{ background: color }} />
          {STATUS_LABELS[status] ?? (status || "Unknown")}
        </span>
        {p.distance_m != null && <span>{fmtDistance(p.distance_m)} away</span>}
        {onRouteHere && (
          <button className="btn route-here" type="button" onClick={onRouteHere}>
            <Icon name="route" size={15} />
            Route here
          </button>
        )}
      </div>

      <div className="stats">
        <div>
          <strong>{p.quality ? `${p.quality.grade} · ${p.quality.score}` : "—"}</strong>
          <span>Quality</span>
        </div>
        <div><strong>{reviews?.avg_rating ? reviews.avg_rating.toFixed(1) : "—"}</strong><span>Rating</span></div>
        <div><strong>{p.length_m ? fmtDistance(p.length_m) : "—"}</strong><span>Length</span></div>
      </div>

      {p.quality && (
        <div className="quality">
          <p className="quality-summary">
            Grade {p.quality.grade} — {p.quality.summary}. {p.quality.note}
          </p>
          {p.quality.review_count ? (
            <p className="sub">
              Permit grade {p.quality.permit_grade} ({p.quality.permit_score}) · community{" "}
              {p.quality.review_avg?.toFixed(1)}/5 from {p.quality.review_count} review(s)
            </p>
          ) : null}
          <ul className="quality-reasons">
            {p.quality.reasons.map((r, i) => (
              <li key={i}>
                {r.label}
                {r.points !== 0 && <span> ({r.points > 0 ? `+${r.points}` : r.points})</span>}
              </li>
            ))}
          </ul>
          <p className="sub">Confidence: {p.quality.confidence}</p>
        </div>
      )}

      <dl className="info">
        {info.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <details className="more">
        <summary>More permit details</summary>
        <dl className="info">
          {more.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      </details>

      <div className="reviews-head">
        <h3>Reviews{reviews?.review_count ? ` (${reviews.review_count})` : ""}</h3>
        {!writing && <button className="btn" type="button" onClick={() => setWriting(true)}>Write a review</button>}
      </div>

      {writing && (
        <form onSubmit={submit} className="review-form">
          <div className="rate" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                type="button" key={n} role="radio" aria-checked={n === rating} aria-label={`${n} stars`}
                className={n <= rating ? "on" : ""} onClick={() => setRating(n)}
              >
                <Icon name="star" size={28} filled={n <= rating} />
              </button>
            ))}
          </div>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Condition, washouts, gates, vehicle needed…"
            rows={3}
          />
          <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Your name (optional)" />
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setWriting(false)}>Cancel</button>
            <button type="submit" className="btn primary" disabled={!rating || saving}>Post review</button>
          </div>
        </form>
      )}

      {reviews?.review_count === 0 && !writing && <p className="sub">No reviews yet. Been on this road? Add one.</p>}
      <ul className="reviews">
        {reviews?.reviews.map((r) => (
          <li key={r.id}>
            <div className="review-top">
              <Stars value={r.rating} />
              <strong>{r.author}</strong>
              <span className="sub">{new Date(r.created_at).toLocaleDateString()}</span>
            </div>
            {r.comment && <p>{r.comment}</p>}
            <div className="review-actions">
              <button
                type="button" className="btn small" disabled={r.mine || r.confirmed_by_me}
                onClick={() => vote(r.id, "confirm")}
                title={r.mine ? "You wrote this review" : "I drove this too — this is accurate"}
              >
                ✓ Confirm{r.confirm_count ? ` (${r.confirm_count})` : ""}
              </button>
              <button
                type="button" className="btn small" disabled={r.mine || r.flagged_by_me}
                onClick={() => vote(r.id, "flag")}
                title="Report this review — two flags hide it"
              >
                Flag{r.flagged_by_me ? "ged" : ""}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
