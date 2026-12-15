# Workout Records

Build and read kind 1301 workout records - runs, rides, hikes and gym sessions - plus the exercise and workout templates they can reference.

::: warning Experimental
[NIP-101e "Workout Events"](https://github.com/nostr-protocol/nips/pull/1816) is still an open PR, and the kind 1301 records in the wild come in two shapes. This module reads both into one result and writes records that read in clients that know either shape. It follows the NIP as it changes.
:::

## Import

```ts
import { workout } from 'nostr-core'
// or, as a subpath
import * as workout from 'nostr-core/workout'
// or import individual functions
import {
  createWorkoutRecordTemplate,
  createWorkoutRecord,
  parseWorkoutRecord,
  isWorkoutRecord,
  readExerciseParams,
  createExerciseTemplateEventTemplate,
  createExerciseTemplateEvent,
  parseExerciseTemplate,
  createWorkoutTemplateEventTemplate,
  createWorkoutTemplateEvent,
  parseWorkoutTemplate,
  WORKOUT_RECORD_KIND,
  EXERCISE_TEMPLATE_KIND,
  WORKOUT_TEMPLATE_KIND,
} from 'nostr-core'
```

## Event Kinds

| Constant | Value | Description |
|----------|-------|-------------|
| `WORKOUT_RECORD_KIND` | `1301` | A completed workout |
| `EXERCISE_TEMPLATE_KIND` | `33401` | Addressable: how one exercise is recorded |
| `WORKOUT_TEMPLATE_KIND` | `33402` | Addressable: a planned session of exercises |

## The two shapes of kind 1301

| | NIP-101e (PR #1816) | Cardio (RUNSTR, live for runs) |
|---|---|---|
| `exercise` | Template reference, repeated: `["exercise", "33401:<pubkey>:<d>", "<relay>", ...params]` | Plain activity name: `["exercise", "running"]` |
| Kind of workout | `type`: strength, circuit, emom, amrap | none; hashtag `["t", "Running"]` |
| Time | `start`, `end` (unix seconds), `completed` | `duration` (`HH:MM:SS`), `workout_start_time` |
| Distance | none | `["distance", "5.00", "km"]` or `mi` |
| Climb | none | `elevation_gain`, `elevation_loss` (`m` or `ft`) |
| Pace and splits | none | `avg_pace` (`MM:SS`, `min/km` or `min/mi`), `split`, `split_pace` |
| Other | `rounds_completed`, `interval`, `template`, `pr`, `t` | `source`, `calories`, `steps`, ... |

## parseWorkoutRecord

```ts
parseWorkoutRecord(event: NostrEvent): ParsedWorkoutRecord | null
```

Reads either shape. Returns `null` when [`isWorkoutRecord`](#isworkoutrecord) is false. Measures come back in metric.

```ts
type ParsedWorkoutRecord = {
  identifier?: string            // d
  title?: string
  type?: WorkoutType             // 'strength' | 'circuit' | 'emom' | 'amrap' | string
  activity?: string              // plain exercise name, e.g. 'running'
  exercises: WorkoutExercise[]   // template references with their set values
  start?: number                 // unix seconds: start, or workout_start_time
  end?: number
  durationSeconds?: number       // the duration tag when present, otherwise end - start
  completed?: boolean
  roundsCompleted?: number
  intervalSeconds?: number
  distanceMeters?: number
  elevationGainMeters?: number
  elevationLossMeters?: number
  avgPaceSecondsPerKm?: number
  splits: WorkoutSplit[]         // { number, timeSeconds?, paceSecondsPerKm? }
  source?: string                // e.g. 'gps', 'manual'
  calories?: number
  steps?: number
  template?: WorkoutAddressRef   // { address, relay? }
  personalRecords: WorkoutPersonalRecord[]  // { exercise, metric, value }
  hashtags: string[]
  route?: WorkoutAddressRef      // `a` tag: the addressable event carrying the track
  notes: string                  // content
  extraTags: string[][]          // tags the module does not read, untouched
}

type WorkoutExercise = { address: string; relay?: string; params: string[] }
```

`durationSeconds` prefers the `duration` tag because in a cardio record it is the moving time, which is shorter than `end - start` when the recording was paused.

A recognised tag whose value cannot be read (a distance without a known unit, a pace that is not `MM:SS`) is left out of the result.

### readExerciseParams

```ts
readExerciseParams(params: string[], format: string[]): Record<string, string>
```

An `exercise` tag's values follow the referenced template's `format` tag. Name them:

```ts
const template = parseExerciseTemplate(templateEvent)!
readExerciseParams(record.exercises[0].params, template.format)
// { weight: '80', reps: '12', rpe: '7', set_type: 'normal' }
```

## isWorkoutRecord

```ts
isWorkoutRecord(event: { kind: number; tags: string[][] }): boolean
```

Kind 1301 is also the kind nmail uses for gift-wrapped mail rumors. A cheap check before parsing: true when the event is kind 1301, has a workout tag (`exercise`, `start`, `end`, `completed`, `duration`, `distance` or `workout_start_time`), and has no `subject` tag.

## createWorkoutRecordTemplate / createWorkoutRecord

```ts
createWorkoutRecordTemplate(input: WorkoutRecordInput): EventTemplate
createWorkoutRecord(input: WorkoutRecordInput, secretKey: Uint8Array): NostrEvent
```

Always writes the NIP-101e core: `d` (a random UUID unless `identifier` is given), `title`, `start`, `end`, `completed` (default `true`), and `type` when given.

With `distanceMeters` it also writes the cardio tags - `distance`, `duration` (default `end - start`), `workout_start_time`, `elevation_gain`, `elevation_loss`, `avg_pace` (computed from distance and duration unless given), `split` and `split_pace` - so the record reads in clients that know only one shape. `units: 'imperial'` writes miles, feet and `min/mi`; the input stays metric.

`activity` is written as a plain `["exercise", "<name>"]`. For a session without an exercise template that is what renders in clients today; NIP-101e readers that expect a template reference skip it.

```ts
const record = workout.createWorkoutRecord({
  title: 'Sunday long run',
  activity: 'running',
  start: 1765700000,
  end: 1765705400,
  distanceMeters: 15_200,
  durationSeconds: 5220,               // moving time
  elevationGainMeters: 180,
  splits: [{ number: 1, timeSeconds: 342, paceSecondsPerKm: 342 }],
  source: 'gps',
  hashtags: ['running'],
  route: { address: `30000:${pubkey}:track-2026-12-14`, relay: 'wss://relay.example.com' },
  notes: 'Easy pace along the river.',
}, sk)
```

| Field | Type | Notes |
|-------|------|-------|
| `title` | `string` | Required |
| `start`, `end` | `number` | Unix seconds; `end` not before `start` |
| `identifier` | `string?` | `d` tag; random UUID by default |
| `type` | `WorkoutType?` | |
| `completed` | `boolean?` | Default `true` |
| `activity` | `string?` | Plain activity name |
| `exercises` | `WorkoutExercise[]?` | Template references with set values |
| `roundsCompleted`, `intervalSeconds` | `number?` | |
| `template` | `WorkoutAddressRef?` | The workout template followed |
| `personalRecords` | `WorkoutPersonalRecord[]?` | Written as `["pr", "<exercise>,<metric>,<value>"]` |
| `distanceMeters` | `number?` | Turns on the cardio tags |
| `durationSeconds`, `elevationGainMeters`, `elevationLossMeters`, `avgPaceSecondsPerKm` | `number?` | |
| `splits` | `WorkoutSplit[]?` | |
| `source`, `calories`, `steps` | | |
| `route` | `WorkoutAddressRef?` | `a` tag to the event carrying the track |
| `units` | `'metric' \| 'imperial'` | Units of the cardio tags; default metric |
| `hashtags`, `notes`, `extraTags` | | |

**Throws** when `start` / `end` are not unix seconds, `end` is before `start`, or a measure is negative.

::: tip Routes
Neither shape carries the track itself, and no route standard exists yet ([NIP-113](https://github.com/nostr-protocol/nips/pull/1423) is open). Link the record to an addressable event that holds the track with `route`; GPX, KML, FIT and polylines stay in the client.
:::

## Exercise templates (kind 33401)

```ts
type ExerciseTemplate = {
  identifier: string
  title: string
  format: string[]        // e.g. ['weight', 'reps', 'rpe', 'set_type']
  formatUnits: string[]   // e.g. ['kg', 'count', '0-10', 'warmup|normal|drop|failure']
  equipment: string       // barbell, dumbbell, bodyweight, machine, cardio
  difficulty?: string     // beginner, intermediate, advanced
  hashtags?: string[]
  instructions?: string   // content
  extraTags?: string[][]
}

createExerciseTemplateEventTemplate(template: ExerciseTemplate): EventTemplate
createExerciseTemplateEvent(template: ExerciseTemplate, secretKey: Uint8Array): NostrEvent
parseExerciseTemplate(event: NostrEvent): ExerciseTemplate | null
```

## Workout templates (kind 33402)

```ts
type WorkoutTemplate = {
  identifier: string
  title: string
  type: WorkoutType
  exercises: WorkoutExercise[]
  rounds?: number
  durationSeconds?: number
  intervalSeconds?: number
  restBetweenRoundsSeconds?: number
  hashtags?: string[]
  notes?: string          // content
  extraTags?: string[][]
}

createWorkoutTemplateEventTemplate(template: WorkoutTemplate): EventTemplate
createWorkoutTemplateEvent(template: WorkoutTemplate, secretKey: Uint8Array): NostrEvent
parseWorkoutTemplate(event: NostrEvent): WorkoutTemplate | null
```
