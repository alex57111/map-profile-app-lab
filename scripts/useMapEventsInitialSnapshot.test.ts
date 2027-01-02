import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const hook = readFileSync(new URL('../src/hooks/useMapEvents.ts', import.meta.url), 'utf8')
const supabaseAdapter = readFileSync(new URL('../src/lib/adapters/supabase/events.ts', import.meta.url), 'utf8')
const mockAdapter = readFileSync(new URL('../src/lib/adapters/mock/events.ts', import.meta.url), 'utf8')

// Each adapter supplies the initial list through subscribeToEvents. The hook
// must not issue an additional full-table request when the map screen opens.
assert.doesNotMatch(hook, /refreshEvents\(['"]screenOpen['"]\)/)
assert.match(supabaseAdapter, /void resync\(["']initialFetch["']\)/)
assert.match(mockAdapter, /onUpdate\(activeEvents\(\)\)/)

console.log('PASS: map screen relies on the adapter initial snapshot without a duplicate fetch')
