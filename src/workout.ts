import { finalizeEvent, type NostrEvent, type EventTemplate } from './event.js'
import { bytesToHex, randomBytes } from './utils.js'

/**
 * Workout records (kind 1301), with exercise and workout templates.
 *
 * EXPERIMENTAL. NIP-101e "Workout Events" (nostr-protocol/nips#1816) is still
 * an open PR, and the kind 1301 records in the wild come in two shapes:
 *
 * - **NIP-101e**: `exercise` tags reference kind 33401 exercise templates and
 *   carry each set's values; `type`, `start`, `end` and `completed` describe
 *   the session.
 * - **Cardio** (RUNSTR, live for runs): `exercise` holds a plain activity name
 *   such as `running`; `distance`, `duration`, `elevation_gain`, `avg_pace`
 *   and `split` tags carry the measures.
 *
 * {@link parseWorkoutRecord} reads both into one result with metric measures.
 * {@link createWorkoutRecordTemplate} always writes the NIP-101e core and adds
 * the cardio tags for a distance-based activity, so a record reads in clients
 * that know only one of the shapes. This module follows the NIP as it changes.
 */

// ── Event Kinds ────────────────────────────────────────────────────────

/** A completed workout. Also used by nmail for mail rumors: see {@link isWorkoutRecord}. */
export const WORKOUT_RECORD_KIND = 1301

/** Addressable exercise template: how one exercise is recorded. */
export const EXERCISE_TEMPLATE_KIND = 33401

/** Addressable workout template: a planned session of exercises. */
export const WORKOUT_TEMPLATE_KIND = 33402

// ── Types ──────────────────────────────────────────────────────────────

/** NIP-101e lists these; the NIP allows others. */
export type WorkoutType = 'strength' | 'circuit' | 'emom' | 'amrap' | (string & {})

/** A reference to an addressable event (`<kind>:<pubkey>:<d>`) with an optional relay hint. */
export type WorkoutAddressRef = {
  address: string
  relay?: string
}

/**
 * One `exercise` tag in the NIP-101e shape: a set of an exercise template.
 *
 * `params` are the set's values in the order of the template's `format` tag,
 * as text (e.g. `['80', '12', '7', 'normal']` for weight, reps, rpe,
 * set_type). Name them with {@link readExerciseParams}.
 */
export type WorkoutExercise = WorkoutAddressRef & {
  params: string[]
}

/** One split of a distance-based activity. */
export type WorkoutSplit = {
  /** Split number, from 1. */
  number: number
  /** The split's time, in seconds (written as `HH:MM:SS`). */
  timeSeconds?: number
  /** The split's pace, in seconds per km. */
  paceSecondsPerKm?: number
}

/** A `pr` tag: a personal record set on an exercise. */
export type WorkoutPersonalRecord = {
  /** `<kind>:<pubkey>:<d>` of the exercise template. */
  exercise: string
  metric: string
  value: string
}

export type ParsedWorkoutRecord = {
  /** The `d` tag. */
  identifier?: string
  title?: string
  type?: WorkoutType
  /** The plain activity name of a cardio record, e.g. `running`. */
  activity?: string
  /** Exercise template references with their set values (NIP-101e). */
  exercises: WorkoutExercise[]
  /** Unix seconds: the `start` tag, or `workout_start_time`. */
  start?: number
  /** Unix seconds. */
  end?: number
  /**
   * The `duration` tag when present (moving time in a cardio record),
   * otherwise `end - start`.
   */
  durationSeconds?: number
  completed?: boolean
  roundsCompleted?: number
  intervalSeconds?: number
  distanceMeters?: number
  elevationGainMeters?: number
  elevationLossMeters?: number
  avgPaceSecondsPerKm?: number
  splits: WorkoutSplit[]
  /** e.g. `gps` or `manual`. */
  source?: string
  calories?: number
  steps?: number
  template?: WorkoutAddressRef
  personalRecords: WorkoutPersonalRecord[]
  hashtags: string[]
  /** An `a` tag pointing to an addressable event that carries the track. */
  route?: WorkoutAddressRef
  /** The event content. */
  notes: string
  /** Tags this module does not read, untouched. */
  extraTags: string[][]
}

export type WorkoutRecordInput = {
  /** The `d` tag. A random UUID when omitted. */
  identifier?: string
  title: string
  type?: WorkoutType
  /** Unix seconds. */
  start: number
  /** Unix seconds, not before `start`. */
  end: number
  /** Default: true. */
  completed?: boolean
  /**
   * Plain activity name for a session without an exercise template, e.g.
   * `running`. Written as `["exercise", "<name>"]`, the shape clients render
   * today.
   */
  activity?: string
  exercises?: WorkoutExercise[]
  roundsCompleted?: number
  intervalSeconds?: number
  template?: WorkoutAddressRef
  personalRecords?: WorkoutPersonalRecord[]
  hashtags?: string[]
  notes?: string
  /** Distance; when set, the cardio tags are written too. */
  distanceMeters?: number
  /** Moving time. Default for a distance-based record: `end - start`. */
  durationSeconds?: number
  elevationGainMeters?: number
  elevationLossMeters?: number
  /** Default for a distance-based record: from the distance and duration. */
  avgPaceSecondsPerKm?: number
  splits?: WorkoutSplit[]
  source?: string
  calories?: number
  steps?: number
  /** An addressable event that carries the track, linked with an `a` tag. */
  route?: WorkoutAddressRef
  /** Units of the cardio tags. Default: `metric` (km, m, min/km). */
  units?: 'metric' | 'imperial'
  extraTags?: string[][]
}

export type ExerciseTemplate = {
  identifier: string
  title: string
  /** Parameter names, e.g. `['weight', 'reps', 'rpe', 'set_type']`. */
  format: string[]
  /** One unit per parameter, e.g. `['kg', 'count', '0-10', 'warmup|normal|drop|failure']`. */
  formatUnits: string[]
  /** e.g. barbell, dumbbell, bodyweight, machine, cardio. */
  equipment: string
  /** e.g. beginner, intermediate, advanced. */
  difficulty?: string
  hashtags?: string[]
  /** Form instructions (content). */
  instructions?: string
  extraTags?: string[][]
}

export type WorkoutTemplate = {
  identifier: string
  title: string
  type: WorkoutType
  exercises: WorkoutExercise[]
  rounds?: number
  durationSeconds?: number
  intervalSeconds?: number
  restBetweenRoundsSeconds?: number
  hashtags?: string[]
  /** Workout notes (content). */
  notes?: string
  extraTags?: string[][]
}

// ── Units and formats ──────────────────────────────────────────────────

const METERS_PER_KM = 1000
const METERS_PER_MILE = 1609.344
const METERS_PER_FOOT = 0.3048

const ADDRESS = /^\d+:[0-9a-f]{64}:/i

function toNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function toInteger(value: string | undefined): number | undefined {
  const n = toNumber(value)
  return n !== undefined && Number.isSafeInteger(n) ? n : undefined
}

/** `HH:MM:SS`, `MM:SS` or plain seconds. */
function parseClock(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const text = value.trim()
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/.exec(text)
  if (!match) return undefined
  const [, h, m, s] = match
  if (Number(s) > 59 || (h !== undefined && Number(m) > 59)) return undefined
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Seconds as `HH:MM:SS`. */
function formatClock(seconds: number): string {
  const s = Math.round(seconds)
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

/** Seconds as `MM:SS`; minutes may pass 59. */
function formatPace(seconds: number): string {
  const s = Math.round(seconds)
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

function lengthToMeters(value: string | undefined, unit: string | undefined): number | undefined {
  const n = toNumber(value)
  if (n === undefined) return undefined
  switch (unit?.trim().toLowerCase()) {
    case 'km': return n * METERS_PER_KM
    case 'mi': return n * METERS_PER_MILE
    case 'm': return n
    case 'ft': return n * METERS_PER_FOOT
    default: return undefined
  }
}

function paceToSecondsPerKm(value: string | undefined, unit: string | undefined): number | undefined {
  const seconds = parseClock(value)
  if (seconds === undefined) return undefined
  const u = (unit ?? 'min/km').trim().toLowerCase()
  if (u.endsWith('/mi') || u === 'mi') return seconds / (METERS_PER_MILE / METERS_PER_KM)
  if (u.endsWith('/km') || u === 'km') return seconds
  return undefined
}

function randomUUID(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = bytesToHex(b)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function refTag(name: string, ref: WorkoutAddressRef): string[] {
  return ref.relay ? [name, ref.address, ref.relay] : [name, ref.address]
}

function readRef(tag: string[]): WorkoutAddressRef | undefined {
  if (!tag[1]) return undefined
  return tag[2] ? { address: tag[1], relay: tag[2] } : { address: tag[1] }
}

function exerciseTag(ex: WorkoutExercise): string[] {
  return ['exercise', ex.address, ex.relay ?? '', ...ex.params]
}

function readExercise(tag: string[]): WorkoutExercise {
  const ex: WorkoutExercise = { address: tag[1], params: tag.slice(3) }
  if (tag[2]) ex.relay = tag[2]
  return ex
}

function requireSeconds(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`workout: ${field} must be unix seconds`)
}

function requireMeasure(value: number | undefined, field: string): void {
  if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
    throw new Error(`workout: ${field} must be a non-negative number`)
  }
}

/**
 * Name an exercise's set values after its template's `format` tag.
 *
 * ```ts
 * readExerciseParams(['80', '12', '7', 'normal'], ['weight', 'reps', 'rpe', 'set_type'])
 * // { weight: '80', reps: '12', rpe: '7', set_type: 'normal' }
 * ```
 */
export function readExerciseParams(params: string[], format: string[]): Record<string, string> {
  const named: Record<string, string> = {}
  format.forEach((name, i) => {
    if (params[i] !== undefined) named[name] = params[i]
  })
  return named
}

// ── Workout record (kind 1301) ─────────────────────────────────────────

/** Tags that mark a workout record; a mail rumor has none of them. */
const WORKOUT_MARKERS = new Set(['exercise', 'start', 'end', 'completed', 'duration', 'distance', 'workout_start_time'])

/**
 * Cheap shape check for a workout record.
 *
 * Kind 1301 is also the kind nmail uses for gift-wrapped mail rumors, so a
 * client that meets 1301 in both places should check before parsing: true
 * when the event is kind 1301, has a workout tag (`exercise`, `start`, `end`,
 * `completed`, `duration`, `distance` or `workout_start_time`) and no
 * `subject` tag.
 */
export function isWorkoutRecord(event: Pick<NostrEvent, 'kind' | 'tags'>): boolean {
  if (event.kind !== WORKOUT_RECORD_KIND) return false
  let workout = false
  for (const tag of event.tags) {
    if (tag[0] === 'subject') return false
    if (WORKOUT_MARKERS.has(tag[0])) workout = true
  }
  return workout
}

/**
 * Create an unsigned kind 1301 workout record.
 *
 * Always writes the NIP-101e core: `d`, `title`, `start`, `end`,
 * `completed`, and `type` when given. With `distanceMeters` it also writes the
 * cardio tags (`distance`, `duration`, `workout_start_time`, `elevation_gain`,
 * `elevation_loss`, `avg_pace`, `split`, `split_pace`), so the record reads in
 * clients that know either shape. `activity` is written as a plain
 * `["exercise", "<name>"]`, which is what renders for a session without an
 * exercise template today.
 *
 * Throws when `start` / `end` are not unix seconds, `end` is before `start`,
 * or a measure is negative.
 */
export function createWorkoutRecordTemplate(input: WorkoutRecordInput): EventTemplate {
  requireSeconds(input.start, 'start')
  requireSeconds(input.end, 'end')
  if (input.end < input.start) throw new Error('workout: end is before start')
  for (const field of [
    'distanceMeters', 'durationSeconds', 'elevationGainMeters', 'elevationLossMeters',
    'avgPaceSecondsPerKm', 'roundsCompleted', 'intervalSeconds', 'calories', 'steps',
  ] as const) {
    requireMeasure(input[field], field)
  }

  const imperial = input.units === 'imperial'
  const tags: string[][] = [
    ['d', input.identifier ?? randomUUID()],
    ['title', input.title],
  ]
  if (input.type) tags.push(['type', input.type])
  if (input.activity) tags.push(['exercise', input.activity])
  for (const ex of input.exercises ?? []) tags.push(exerciseTag(ex))
  tags.push(['start', String(input.start)])
  tags.push(['end', String(input.end)])
  tags.push(['completed', String(input.completed ?? true)])
  if (input.roundsCompleted !== undefined) tags.push(['rounds_completed', String(input.roundsCompleted)])
  if (input.intervalSeconds !== undefined) tags.push(['interval', String(input.intervalSeconds)])
  if (input.template) tags.push(refTag('template', input.template))
  for (const pr of input.personalRecords ?? []) tags.push(['pr', `${pr.exercise},${pr.metric},${pr.value}`])

  const distance = input.distanceMeters
  const duration = input.durationSeconds ?? (distance !== undefined ? input.end - input.start : undefined)
  if (distance !== undefined) {
    tags.push(imperial
      ? ['distance', (distance / METERS_PER_MILE).toFixed(2), 'mi']
      : ['distance', (distance / METERS_PER_KM).toFixed(2), 'km'])
  }
  if (duration !== undefined) tags.push(['duration', formatClock(duration)])
  if (distance !== undefined) tags.push(['workout_start_time', String(input.start)])

  const elevation = (name: string, meters: number | undefined) => {
    if (meters === undefined) return
    tags.push(imperial
      ? [name, String(Math.round(meters / METERS_PER_FOOT)), 'ft']
      : [name, String(Math.round(meters)), 'm'])
  }
  elevation('elevation_gain', input.elevationGainMeters)
  elevation('elevation_loss', input.elevationLossMeters)

  const pace = input.avgPaceSecondsPerKm
    ?? (distance && duration ? duration / (distance / METERS_PER_KM) : undefined)
  if (pace !== undefined) {
    tags.push(imperial
      ? ['avg_pace', formatPace(pace * (METERS_PER_MILE / METERS_PER_KM)), 'min/mi']
      : ['avg_pace', formatPace(pace), 'min/km'])
  }
  for (const split of input.splits ?? []) {
    if (split.timeSeconds !== undefined) tags.push(['split', String(split.number), formatClock(split.timeSeconds)])
    if (split.paceSecondsPerKm !== undefined) {
      tags.push(['split_pace', String(split.number), String(Math.round(split.paceSecondsPerKm))])
    }
  }

  if (input.source) tags.push(['source', input.source])
  if (input.calories !== undefined) tags.push(['calories', String(Math.round(input.calories))])
  if (input.steps !== undefined) tags.push(['steps', String(Math.round(input.steps))])
  if (input.route) tags.push(refTag('a', input.route))
  for (const t of input.hashtags ?? []) tags.push(['t', t])
  if (input.extraTags) tags.push(...input.extraTags)

  return {
    kind: WORKOUT_RECORD_KIND,
    tags,
    content: input.notes ?? '',
    created_at: Math.floor(Date.now() / 1000),
  }
}

/** Create and sign a kind 1301 workout record. See {@link createWorkoutRecordTemplate}. */
export function createWorkoutRecord(input: WorkoutRecordInput, secretKey: Uint8Array): NostrEvent {
  return finalizeEvent(createWorkoutRecordTemplate(input), secretKey)
}

/**
 * Read a kind 1301 workout record in either shape (NIP-101e or cardio).
 *
 * Returns null when {@link isWorkoutRecord} is false. Measures come back in
 * metric: meters, seconds, seconds per km. A recognised tag whose value cannot
 * be read is left out; tags this module does not read are returned in
 * `extraTags`.
 */
export function parseWorkoutRecord(event: NostrEvent): ParsedWorkoutRecord | null {
  if (!isWorkoutRecord(event)) return null

  const result: ParsedWorkoutRecord = {
    exercises: [],
    splits: [],
    personalRecords: [],
    hashtags: [],
    notes: event.content,
    extraTags: [],
  }
  const splits = new Map<number, WorkoutSplit>()
  const split = (n: string | undefined) => {
    const number = toInteger(n)
    if (number === undefined) return undefined
    let s = splits.get(number)
    if (!s) splits.set(number, (s = { number }))
    return s
  }
  let duration: number | undefined
  let workoutStartTime: number | undefined

  for (const tag of event.tags) {
    const [name, value] = tag
    switch (name) {
      case 'd': result.identifier ??= value; break
      case 'title': result.title ??= value; break
      case 'type': if (value) result.type ??= value; break
      case 'exercise':
        if (!value) break
        if (ADDRESS.test(value)) result.exercises.push(readExercise(tag))
        else result.activity ??= value
        break
      case 'start': result.start ??= toInteger(value); break
      case 'end': result.end ??= toInteger(value); break
      case 'workout_start_time': workoutStartTime ??= toInteger(value); break
      case 'duration': duration ??= parseClock(value); break
      case 'completed':
        if (value === 'true' || value === 'false') result.completed ??= value === 'true'
        break
      case 'rounds_completed': result.roundsCompleted ??= toNumber(value); break
      case 'interval': result.intervalSeconds ??= toNumber(value); break
      case 'distance': result.distanceMeters ??= lengthToMeters(value, tag[2]); break
      case 'elevation_gain': result.elevationGainMeters ??= lengthToMeters(value, tag[2]); break
      case 'elevation_loss': result.elevationLossMeters ??= lengthToMeters(value, tag[2]); break
      case 'avg_pace': result.avgPaceSecondsPerKm ??= paceToSecondsPerKm(value, tag[2]); break
      case 'split': {
        const time = parseClock(tag[2])
        const s = time !== undefined ? split(value) : undefined
        if (s) s.timeSeconds = time
        break
      }
      case 'split_pace': {
        const pace = toNumber(tag[2])
        const s = pace !== undefined ? split(value) : undefined
        if (s) s.paceSecondsPerKm = pace
        break
      }
      case 'source': if (value) result.source ??= value; break
      case 'calories': result.calories ??= toNumber(value); break
      case 'steps': result.steps ??= toInteger(value); break
      case 'template': result.template ??= readRef(tag); break
      case 'pr': {
        const [exercise, metric, ...rest] = (value ?? '').split(',')
        if (exercise && metric && rest.length > 0) {
          result.personalRecords.push({ exercise, metric, value: rest.join(',') })
        }
        break
      }
      case 't': if (value) result.hashtags.push(value); break
      case 'a':
        if (!result.route && value) result.route = readRef(tag)
        else result.extraTags.push(tag)
        break
      default:
        result.extraTags.push(tag)
    }
  }

  result.start ??= workoutStartTime
  if (duration !== undefined) result.durationSeconds = duration
  else if (result.start !== undefined && result.end !== undefined && result.end >= result.start) {
    result.durationSeconds = result.end - result.start
  }
  result.splits = [...splits.values()].sort((a, b) => a.number - b.number)

  // Leave out measures that a tag could not supply.
  const record = result as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) delete record[key]
  }
  return result
}

// ── Exercise template (kind 33401) ─────────────────────────────────────

const EXERCISE_TEMPLATE_TAGS = new Set(['d', 'title', 'format', 'format_units', 'equipment', 'difficulty', 't'])

/** Create an unsigned kind 33401 exercise template. */
export function createExerciseTemplateEventTemplate(template: ExerciseTemplate): EventTemplate {
  const tags: string[][] = [
    ['d', template.identifier],
    ['title', template.title],
    ['format', ...template.format],
    ['format_units', ...template.formatUnits],
    ['equipment', template.equipment],
  ]
  if (template.difficulty) tags.push(['difficulty', template.difficulty])
  for (const t of template.hashtags ?? []) tags.push(['t', t])
  if (template.extraTags) tags.push(...template.extraTags)
  return {
    kind: EXERCISE_TEMPLATE_KIND,
    tags,
    content: template.instructions ?? '',
    created_at: Math.floor(Date.now() / 1000),
  }
}

/** Create and sign a kind 33401 exercise template. */
export function createExerciseTemplateEvent(template: ExerciseTemplate, secretKey: Uint8Array): NostrEvent {
  return finalizeEvent(createExerciseTemplateEventTemplate(template), secretKey)
}

/** Read a kind 33401 exercise template; null for another kind. */
export function parseExerciseTemplate(event: NostrEvent): ExerciseTemplate | null {
  if (event.kind !== EXERCISE_TEMPLATE_KIND) return null
  const find = (name: string) => event.tags.find(t => t[0] === name)
  const result: ExerciseTemplate = {
    identifier: find('d')?.[1] ?? '',
    title: find('title')?.[1] ?? '',
    format: find('format')?.slice(1) ?? [],
    formatUnits: find('format_units')?.slice(1) ?? [],
    equipment: find('equipment')?.[1] ?? '',
  }
  const difficulty = find('difficulty')?.[1]
  if (difficulty) result.difficulty = difficulty
  const hashtags = event.tags.filter(t => t[0] === 't' && t[1]).map(t => t[1])
  if (hashtags.length > 0) result.hashtags = hashtags
  if (event.content) result.instructions = event.content
  const extraTags = event.tags.filter(t => !EXERCISE_TEMPLATE_TAGS.has(t[0]))
  if (extraTags.length > 0) result.extraTags = extraTags
  return result
}

// ── Workout template (kind 33402) ──────────────────────────────────────

const WORKOUT_TEMPLATE_TAGS = new Set([
  'd', 'title', 'type', 'exercise', 'rounds', 'duration', 'interval', 'rest_between_rounds', 't',
])

/** Create an unsigned kind 33402 workout template. */
export function createWorkoutTemplateEventTemplate(template: WorkoutTemplate): EventTemplate {
  const tags: string[][] = [
    ['d', template.identifier],
    ['title', template.title],
    ['type', template.type],
  ]
  for (const ex of template.exercises) tags.push(exerciseTag(ex))
  if (template.rounds !== undefined) tags.push(['rounds', String(template.rounds)])
  if (template.durationSeconds !== undefined) tags.push(['duration', String(template.durationSeconds)])
  if (template.intervalSeconds !== undefined) tags.push(['interval', String(template.intervalSeconds)])
  if (template.restBetweenRoundsSeconds !== undefined) {
    tags.push(['rest_between_rounds', String(template.restBetweenRoundsSeconds)])
  }
  for (const t of template.hashtags ?? []) tags.push(['t', t])
  if (template.extraTags) tags.push(...template.extraTags)
  return {
    kind: WORKOUT_TEMPLATE_KIND,
    tags,
    content: template.notes ?? '',
    created_at: Math.floor(Date.now() / 1000),
  }
}

/** Create and sign a kind 33402 workout template. */
export function createWorkoutTemplateEvent(template: WorkoutTemplate, secretKey: Uint8Array): NostrEvent {
  return finalizeEvent(createWorkoutTemplateEventTemplate(template), secretKey)
}

/** Read a kind 33402 workout template; null for another kind. */
export function parseWorkoutTemplate(event: NostrEvent): WorkoutTemplate | null {
  if (event.kind !== WORKOUT_TEMPLATE_KIND) return null
  const first = (name: string) => event.tags.find(t => t[0] === name)?.[1]
  const result: WorkoutTemplate = {
    identifier: first('d') ?? '',
    title: first('title') ?? '',
    type: first('type') ?? '',
    exercises: event.tags.filter(t => t[0] === 'exercise' && t[1]).map(readExercise),
  }
  const rounds = toNumber(first('rounds'))
  if (rounds !== undefined) result.rounds = rounds
  const duration = parseClock(first('duration'))
  if (duration !== undefined) result.durationSeconds = duration
  const interval = toNumber(first('interval'))
  if (interval !== undefined) result.intervalSeconds = interval
  const rest = toNumber(first('rest_between_rounds'))
  if (rest !== undefined) result.restBetweenRoundsSeconds = rest
  const hashtags = event.tags.filter(t => t[0] === 't' && t[1]).map(t => t[1])
  if (hashtags.length > 0) result.hashtags = hashtags
  if (event.content) result.notes = event.content
  const extraTags = event.tags.filter(t => !WORKOUT_TEMPLATE_TAGS.has(t[0]))
  if (extraTags.length > 0) result.extraTags = extraTags
  return result
}
