# Founder-Skill Clean-Room Recon & Synthesis

Reference: `https://github.com/Jakeschincariol/founder-skill`

## Extracted Core Primitives

1. **Deterministic Unit Economics (`unit_economics.py`)**: Zero-guesswork contribution margin, daily break-even, 12-month ramp, payback month, cash needed, capacity checks, and 3-scenario sensitivity (`Price -10%`, `Volume -20%`, `Unit costs +15%`).
2. **Simulated Buyer Panel (`panel.py`)**: Seeded persona card dealing with largest-remainder segment/behaviour quotas, structured objection mining (`reason_code`, `reason`, `would_change_my_mind`), and 4-point pricing answers.
3. **Van Westendorp Price Sensitivity (`van_westendorp.py`)**: Linearly interpolated curve intersections (`PMC`, `OPP`, `IPP`, `PME`) from 4-point pricing responses with strict monotonic ordering validation.
4. **Computed Launch Verdict (`compile.py`)**: Deterministic readiness gate (`Profitable` / `Not yet` / `Incomplete`) derived from unit contribution, Year-1 operating profit, capacity fit, and panel buy rate.

## Target Mapping for `whatsapp-agent`

| Primitive | Target Module | Operational Value |
| --- | --- | --- |
| Unit Economics & Sensitivity | `src/founder/unit-economics.ts` | Validates offer/broadcast margins after WhatsApp messaging fees, COGS, and overhead |
| Van Westendorp Pricing | `src/founder/van-westendorp.ts` | Computes acceptable price bands (`PMC`–`PME`, `OPP`) from buyer responses |
| Buyer Panel Simulator | `src/founder/buyer-panel.ts` | Pre-flights WhatsApp pitches & broadcast offers against segmented personas before blasting contacts |
| Computed Verdict Gate | `src/founder/verdict.ts` | Produces deterministic Go/No-Go readiness verdict combining economics and demand |
| HTTP API | `src/server/founder-routes.ts` | Exposes `/api/founder/*` endpoints under dashboard auth |
| Cockpit UI | `ui/src/components/OfferLabPage.tsx` | Lazy-loaded `Offer & Economics` workspace in `DashboardCockpit` |
