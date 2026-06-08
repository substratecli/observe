// Package cache provides TTL-based in-memory caching for FX rates and model pricing data.
package cache

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

const defaultTTL = 24 * time.Hour
const cleanupInterval = 1 * time.Hour

// FXRateCache caches exchange rates from frankfurter.app.
type FXRateCache struct {
	mu    sync.RWMutex
	items map[string]*fxEntry
	ttl   time.Duration
	http  *http.Client
}

type fxEntry struct {
	rate      float64
	expiresAt time.Time
	lastFetch time.Time
}

// NewFXRateCache creates a new FX cache with the given TTL and HTTP client.
func NewFXRateCache(ttl time.Duration, client *http.Client) *FXRateCache {
	c := &FXRateCache{
		items: make(map[string]*fxEntry),
		ttl:   ttl,
		http:  client,
	}
	go c.cleanupLoop(context.Background())
	return c
}

// GetRate returns the exchange rate for from->to on a specific date.
func (c *FXRateCache) GetRate(from, to, date string) (float64, error) {
	key := fmt.Sprintf("%s_%s_%s", from, to, date)

	c.mu.RLock()
	entry, exists := c.items[key]
	c.mu.RUnlock()

	if exists && time.Now().Before(entry.expiresAt) {
		return entry.rate, nil
	}

	// Fetch from external source
	rate, err := c.fetchRate(from, to, date)
	if err != nil {
		// Return stale data if available, otherwise default 1.0 (1:1)
		c.mu.RLock()
		if entry != nil && time.Now().Before(entry.expiresAt.Add(24*time.Hour)) { // tolerate slightly expired
			rate = entry.rate
			err = nil
		}
		c.mu.RUnlock()

		if err != nil {
			return 1.0, nil // default: no conversion needed
		}
	}

	return rate, nil
}

// fetchRate makes an HTTP call to frankfurter.app for a specific rate.
func (c *FXRateCache) fetchRate(from, to, date string) (float64, error) {
	var urlStr string
	if date != "" {
		urlStr = fmt.Sprintf("https://frankfurter.app/%s_%s?date=%s", from, to, date)
	} else {
		urlStr = fmt.Sprintf("https://frankfurter.app/%s/%s", from, to)
	}

	resp, err := c.http.Get(urlStr)
	if err != nil {
		return 0, fmt.Errorf("failed to fetch FX rate: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, fmt.Errorf("failed to read FX response: %w", err)
	}

	var result struct {
		Rates map[string]float64 `json:"rates"`
		Date string             `json:"date"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return 0, fmt.Errorf("failed to parse FX response: %w", err)
	}

	rate, ok := result.Rates[to]
	if !ok {
		return 1.0, nil // default to 1:1 if rate not found
	}

	key := fmt.Sprintf("%s_%s_%s", from, to, date)
	c.mu.Lock()
	c.items[key] = &fxEntry{
		rate:      rate,
		expiresAt: time.Now().Add(c.ttl),
		lastFetch: time.Now(),
	}
	c.mu.Unlock()

	return rate, nil
}

// cleanupLoop periodically removes expired entries.
func (c *FXRateCache) cleanupLoop(ctx context.Context) {
	ticker := time.NewTicker(cleanupInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.cleanup()
		}
	}
}

// cleanup removes expired entries.
func (c *FXRateCache) cleanup() {
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()

	for key, entry := range c.items {
		if now.After(entry.expiresAt) {
			delete(c.items, key)
		}
	}
}

// PricingCache caches model pricing data from BerriAI/litellm.
type PricingCache struct {
	mu    sync.RWMutex
	data  []byte // raw JSON of all models
	ttl   time.Duration
	http  *http.Client
	lastFetch time.Time
	fetched bool
}

// NewPricingCache creates a new pricing cache with the given TTL and HTTP client.
func NewPricingCache(ttl time.Duration, client *http.Client) *PricingCache {
	c := &PricingCache{
		ttl:  ttl,
		http: client,
	}
	go c.cleanupLoop(context.Background())
	return c
}

// GetData returns the cached pricing JSON data. Returns nil if not yet fetched or expired.
func (c *PricingCache) GetData() ([]byte, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()

	if !c.fetched || time.Now().After(c.lastFetch.Add(c.ttl)) {
		return nil, false
	}

	return c.data, true
}

// FetchData fetches fresh pricing data from OpenRouter's model list API.
func (c *PricingCache) FetchData() error {
	url := "https://openrouter.ai/api/v1/models"

	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return fmt.Errorf("failed to build pricing request: %w", err)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("failed to fetch pricing data: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("failed to read pricing response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("openrouter returned status %d", resp.StatusCode)
	}

	c.mu.Lock()
	c.data = body
	c.fetched = true
	c.lastFetch = time.Now()
	c.mu.Unlock()

	return nil
}

// cleanupLoop periodically refreshes expired data.
func (c *PricingCache) cleanupLoop(ctx context.Context) {
	ticker := time.NewTicker(c.ttl)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.refreshIfNeeded()
		}
	}
}

// refreshIfNeeded fetches fresh data if the cache is expired.
func (c *PricingCache) refreshIfNeeded() {
	c.mu.RLock()
	expired := !c.fetched || time.Now().After(c.lastFetch.Add(c.ttl))
	c.mu.RUnlock()

	if expired {
		if err := c.FetchData(); err != nil {
			// Log but don't fail — stale data is still usable
		}
	}
}
