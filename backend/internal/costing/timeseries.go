package costing

// buildTimeSeriesFromRows generates a time series of power cost / energy points
// by bucketing rows by their start timestamp. The total energy passed in is
// distributed proportionally across buckets by active duration, ensuring the
// sum of all time-series points equals the headline totals.
//
// numBuckets is clamped between 8 and 48. Callers pass the already-computed
// energyKwh total and tariff so the distribution is consistent across methods.
func buildTimeSeriesFromRows(rows []RuntimeRow, energyKwh, tariff float64, numBuckets int) []TimePoint {
	if len(rows) == 0 || energyKwh <= 0 {
		return nil
	}

	if numBuckets < 8 {
		numBuckets = 8
	}
	if numBuckets > 48 {
		numBuckets = 48
	}

	// Find the time span of the data.
	minMs := rows[0].Ts.UnixMilli()
	maxMs := rows[0].Ts.UnixMilli() + rows[0].DurationMs
	for _, r := range rows {
		s := r.Ts.UnixMilli()
		e := s + r.DurationMs
		if s < minMs {
			minMs = s
		}
		if e > maxMs {
			maxMs = e
		}
	}
	if maxMs <= minMs {
		maxMs = minMs + 3_600_000 // 1 h minimum span
	}

	bucketMs := (maxMs - minMs) / int64(numBuckets)
	if bucketMs < 1000 {
		bucketMs = 1000 // 1 s minimum bucket
	}

	// Sum duration_ms per bucket (weighted by row start time).
	bucketDuration := make([]float64, numBuckets)
	var totalDuration float64
	for _, r := range rows {
		idx := int((r.Ts.UnixMilli() - minMs) / bucketMs)
		if idx >= numBuckets {
			idx = numBuckets - 1
		}
		if idx < 0 {
			idx = 0
		}
		d := float64(r.DurationMs)
		bucketDuration[idx] += d
		totalDuration += d
	}

	if totalDuration == 0 {
		return nil
	}

	// Distribute total energy proportionally across buckets.
	points := make([]TimePoint, 0, numBuckets)
	for i, dur := range bucketDuration {
		if dur == 0 {
			continue // skip empty buckets to keep the series sparse
		}
		share := dur / totalDuration
		e := energyKwh * share
		points = append(points, TimePoint{
			T:         (minMs + int64(i)*bucketMs) / 1000, // Unix seconds
			EnergyKwh: e,
			PowerUsd:  e * tariff,
		})
	}
	return points
}

// buildTimeSeriesFromIntervals generates a time series from merged intervals
// (used by mergedIntervals method). Energy within each bucket equals the
// proportion of merged-interval active time in that bucket × total energy.
func buildTimeSeriesFromIntervals(merged []Interval, energyKwh, tariff float64, numBuckets int) []TimePoint {
	if len(merged) == 0 || energyKwh <= 0 {
		return nil
	}

	if numBuckets < 8 {
		numBuckets = 8
	}
	if numBuckets > 48 {
		numBuckets = 48
	}

	minMs := merged[0].StartMs
	maxMs := merged[len(merged)-1].EndMs
	if maxMs <= minMs {
		maxMs = minMs + 3_600_000
	}

	bucketMs := (maxMs - minMs) / int64(numBuckets)
	if bucketMs < 1000 {
		bucketMs = 1000
	}

	// Compute active ms per bucket by intersecting each merged interval.
	bucketActive := make([]float64, numBuckets)
	var totalActive float64
	for _, iv := range merged {
		for i := 0; i < numBuckets; i++ {
			bStart := minMs + int64(i)*bucketMs
			bEnd := bStart + bucketMs
			// Intersection of [iv.StartMs, iv.EndMs) with [bStart, bEnd)
			start := bStart
			if iv.StartMs > start {
				start = iv.StartMs
			}
			end := bEnd
			if iv.EndMs < end {
				end = iv.EndMs
			}
			if end > start {
				d := float64(end - start)
				bucketActive[i] += d
				totalActive += d
			}
		}
	}

	if totalActive == 0 {
		return nil
	}

	points := make([]TimePoint, 0, numBuckets)
	for i, active := range bucketActive {
		if active == 0 {
			continue
		}
		share := active / totalActive
		e := energyKwh * share
		points = append(points, TimePoint{
			T:         (minMs + int64(i)*bucketMs) / 1000,
			EnergyKwh: e,
			PowerUsd:  e * tariff,
		})
	}
	return points
}

// chooseBuckets picks a sensible number of time-series buckets for the data span.
func chooseBuckets(rows []RuntimeRow) int {
	if len(rows) == 0 {
		return 24
	}
	minMs := rows[0].Ts.UnixMilli()
	maxMs := minMs
	for _, r := range rows {
		t := r.Ts.UnixMilli()
		if t < minMs {
			minMs = t
		}
		if t > maxMs {
			maxMs = t
		}
	}
	spanHours := float64(maxMs-minMs) / 3_600_000.0
	switch {
	case spanHours <= 2:
		return 12 // 10-min buckets
	case spanHours <= 25:
		return 24 // ~1-hour buckets
	case spanHours <= 8*24:
		return 28 // ~6-hour buckets for 7d
	default:
		return 30 // ~1-day buckets for 30d
	}
}
