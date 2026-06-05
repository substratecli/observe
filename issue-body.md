## Problem

The heatmap on the Overview screen (Request Volume chart) displays time axes in UTC instead of the user's local timezone. Users need to see time mapped to their local timezone for accurate correlation with their actual usage patterns.

## Current Behavior

- Heatmap X-axis shows UTC timestamps
- No timezone indicator shown to the user
- Users cannot easily correlate heatmap data with their local working hours

## Expected Behavior

- Heatmap time axis should reflect the user's browser local timezone
- Time labels should match what users see on their device clock (e.g., if user is in AEST (+10:00), 23:00 UTC shows as 09:00)
- Alternatively, show a timezone indicator badge near the chart

## Technical Details

### Files to Investigate

- `frontend/src/screens/OverviewScreen.tsx` — heatmap rendering and time axis setup
- `frontend/src/components/charts/Heatmap.tsx` — visx heatmap component, x-axis scale configuration
- `backend/api/heatmap.go` — whether backend returns UTC timestamps or handles conversion
- `frontend/src/lib/format.ts` — any shared timestamp formatting utilities

### Likely Fix Location

The time axis ticks on the heatmap are likely using raw epoch values or ISO strings in UTC. The fix should:

1. Convert UTC timestamps to local timezone before rendering (via d3-time-format / visx scale)
2. Or configure the x-axis tick formatter to use `.tz()` local offset

### Reproduction Steps

1. Deploy Substrate Observe with a LiteLLM proxy generating traffic
2. Open the Overview screen in a browser set to a non-UTC timezone (e.g., Sydney AEST, London BST)
3. Compare heatmap time labels against known request timestamps in your local timezone
4. Verify the mismatch between displayed times and actual request times

## Impact

Medium — not breaking functionality but makes it difficult for users to correlate heatmap data with their local working patterns and identify peak usage windows.
