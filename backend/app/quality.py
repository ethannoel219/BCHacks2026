"""Road quality score, estimated from permit data.

The live road_segments table has NO direct condition / survey field, so
this is an estimate, not a measurement. It is deliberately transparent:
every point change is listed in `reasons`, so the frontend can show why
a road got its grade instead of presenting a made-up number.

Signals used (all present in the table):
- LIFE_ST_CD: ACTIVE / PENDING / RETIRED. Status is administrative, not
  condition — PENDING is penalised most, because a pending road is in
  limbo and likely unmaintained, often worse than a formally retired one.
- Dates (stored as numbers like 19950501 or 20130227142912):
  AWARD_DATE, RETIRE_DT, EXPIRY_DT.
- FIL_TP_DSC: Forest Service Roads are built/maintained to a standard;
  Road Permits are not, and Special Use Permits less so.

Not used: length (a long road is not a bad road), and slope/terrain —
that needs elevation data and is not in the table yet.

Grades: 90+ A, 80-89 B, 70-79 C, 60-69 D, below 60 F.

Reviews (see blend_with_reviews): a 1-5 star average becomes a score
out of 100 (5 stars = 100, 1 star = 20). With 1-2 reviews the permit
score moves 25% of the way toward the review score; with 3+ reviews,
50%. The total move is capped at 20 points, so reviews can shift a
grade by about one letter, never turn an A into an F on their own.
Confirmed reviews count double in the average.
"""
from __future__ import annotations

from datetime import date
from typing import Any


def parse_year(value: Any) -> int | None:
    """First 4 digits of a date value like 19950501 or 20130227142912."""
    if value is None:
        return None
    digits = "".join(ch for ch in str(value) if ch.isdigit())
    if len(digits) < 4:
        return None
    year = int(digits[:4])
    return year if 1800 <= year <= 2100 else None


def grade_for(score: int) -> str:
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 60:
        return "D"
    return "F"


def score_road(row: dict[str, Any]) -> dict[str, Any]:
    """Score one road_segments row. `row` uses the table's column names."""
    now = date.today().year
    score = 100
    reasons: list[dict[str, Any]] = []

    def add(points: int, label: str) -> None:
        nonlocal score
        score += points
        reasons.append({"points": points, "label": label})

    status = str(row.get("LIFE_ST_CD") or "").strip().upper()
    award_year = parse_year(row.get("AWARD_DATE"))
    retire_year = parse_year(row.get("RETIRE_DT"))
    expiry_year = parse_year(row.get("EXPIRY_DT"))

    if status == "ACTIVE":
        if award_year is not None:
            # Age / wear: -1 per 2 years since awarded, capped at -20.
            add(-min((now - award_year) // 2, 20), f"Active, awarded {award_year}")
        else:
            reasons.append({"points": 0, "label": "Active, award date unknown"})
    elif status == "PENDING":
        add(-30, "Pending — in limbo, likely unmaintained")
    elif status == "RETIRED":
        add(-20, "Retired")
        if retire_year is not None:
            add(-min(now - retire_year, 20), f"Retired {now - retire_year} years ago")
    elif status:
        add(-25, f"Status {status} (unknown)")
    else:
        add(-25, "Status unknown")

    file_type = str(row.get("FIL_TP_DSC") or "").strip()
    if file_type == "Forest Service Road":
        add(5, "Forest Service Road — maintained standard")
    elif "Special Use" in file_type:
        add(-5, "Special Use Permit")

    if expiry_year is not None and expiry_year < now:
        add(-10, f"Permit expired {expiry_year}")

    score = max(0, min(100, score))
    grade = grade_for(score)

    has_date = award_year is not None or retire_year is not None or expiry_year is not None
    confidence = "high" if status and has_date else "medium" if status else "low"

    summary = {
        "A": "Likely in good shape",
        "B": "Likely drivable, some wear",
        "C": "Use with caution",
        "D": "Likely rough / overgrown",
        "F": "Likely poor — expect washouts or closure",
    }[grade]

    return {
        "score": score,
        "grade": grade,
        "permit_score": score,
        "permit_grade": grade,
        "review_avg": None,
        "review_count": 0,
        "confidence": confidence,
        "summary": summary,
        "reasons": reasons,
        "note": "Estimated from permit data — not a field survey.",
    }


def blend_with_reviews(
    permit: dict[str, Any],
    review_avg: float | None,
    review_count: int,
) -> dict[str, Any]:
    """Pull a permit grade toward the community rating, capped and gated."""
    if not review_count or review_avg is None:
        return permit
    review_score = round(review_avg / 5 * 100)
    weight = 0.25 if review_count <= 2 else 0.5
    shift = weight * (review_score - permit["permit_score"])
    shift = max(-20, min(20, shift))
    final = max(0, min(100, round(permit["permit_score"] + shift)))
    grade = grade_for(final)
    out = dict(permit)
    out["score"] = final
    out["grade"] = grade
    out["review_avg"] = round(review_avg, 1)
    out["review_count"] = review_count
    out["reasons"] = [
        *permit["reasons"],
        {
            "points": int(round(shift)),
            "label": f"Community reviews: {review_avg:.1f}/5 from {review_count} review(s)",
        },
    ]
    out["summary"] = {
        "A": "Likely in good shape",
        "B": "Likely drivable, some wear",
        "C": "Use with caution",
        "D": "Likely rough / overgrown",
        "F": "Likely poor — expect washouts or closure",
    }[grade]
    out["note"] = "Permit estimate, adjusted by community reviews."
    return out
