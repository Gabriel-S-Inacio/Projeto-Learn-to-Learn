import { bigint, boolean, date, index, integer, jsonb, pgEnum, numeric, pgTable, primaryKey, serial, text, timestamp, unique, uniqueIndex, varchar } from 'drizzle-orm/pg-core'

export const userRole = pgEnum('user_role', ['STUDENT', 'ADMIN'])

export const googleCalendarConnection = pgTable('google_calendar_connection', {
  id: integer('id').primaryKey().default(1),
  status: varchar('status', { length: 20 }).notNull().default('DISCONNECTED'),
  accountEmail: text('account_email'),
  calendarId: text('calendar_id'),
  encryptedTokens: text('encrypted_tokens'),
  lastErrorCode: varchar('last_error_code', { length: 64 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
export const lessonSlotStatus = pgEnum('lesson_slot_status', ['AVAILABLE', 'BOOKED', 'BLOCKED', 'COMPLETED'])
export const lessonType = pgEnum('lesson_type', ['TRIAL', 'REGULAR'])
export const notificationDeliveryStatus = pgEnum('notification_delivery_status', ['SENT', 'FAILED', 'SKIPPED'])
export const leadStatus = pgEnum('lead_status', ['NEW', 'INTERESTED', 'SCHEDULED', 'TRIAL_COMPLETED', 'CONVERTED', 'LOST', 'PROPOSAL_PRESENTED', 'DELINQUENT'])
export const leadSource = pgEnum('lead_source', ['FORM', 'REGISTER', 'SCHEDULE', 'MANUAL'])

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  email: varchar('email', { length: 320 }).notNull(),
  phone: varchar('phone', { length: 32 }),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull().default('STUDENT'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('users_email_unique').on(table.email)])

export const authSessions = pgTable('auth_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('auth_sessions_user_id_idx').on(table.userId), index('auth_sessions_expires_at_idx').on(table.expiresAt)])

export const googleCalendarOauthStates = pgTable('google_calendar_oauth_states', {
  stateHash: varchar('state_hash', { length: 64 }).primaryKey(),
  adminId: integer('admin_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sessionHash: varchar('session_hash', { length: 64 }).notNull(),
  encryptedVerifier: text('encrypted_verifier').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [index('google_calendar_oauth_expiry_idx').on(table.expiresAt)])

export const googleCalendarEvents = pgTable('google_calendar_events', {
  bookingId: integer('booking_id').primaryKey(),
  eventId: varchar('event_id', { length: 64 }).notNull().unique(),
  calendarId: text('calendar_id').notNull(),
  desiredStatus: varchar('desired_status', { length: 16 }).notNull(),
  payload: jsonb('payload').notNull(),
  revision: integer('revision').notNull().default(1),
  syncedRevision: integer('synced_revision').notNull().default(0),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  lastErrorCode: varchar('last_error_code', { length: 64 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const googleCalendarAudit = pgTable('google_calendar_audit', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  adminId: integer('admin_id'),
  bookingId: integer('booking_id'),
  action: varchar('action', { length: 32 }).notNull(),
  status: varchar('status', { length: 16 }).notNull(),
  failureCode: varchar('failure_code', { length: 64 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('password_reset_tokens_user_id_idx').on(table.userId),
  index('password_reset_tokens_expires_at_idx').on(table.expiresAt),
])

export const lessonSlots = pgTable('lesson_slots', {
  id: serial('id').primaryKey(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  durationMinutes: integer('duration_minutes').notNull().default(60),
  type: lessonType('type'),
  status: lessonSlotStatus('status').notNull().default('AVAILABLE'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('lesson_slots_starts_at_unique').on(table.startsAt), index('lesson_slots_status_starts_at_idx').on(table.status, table.startsAt)])

export const lessonBookings = pgTable('lesson_bookings', {
  id: serial('id').primaryKey(),
  slotId: integer('slot_id').notNull().references(() => lessonSlots.id, { onDelete: 'restrict' }),
  studentId: integer('student_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  type: lessonType('type').notNull(),
  cancellationReason: text('cancellation_reason'),
  cancelledBy: integer('cancelled_by').references(() => users.id, { onDelete: 'restrict' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique('lesson_bookings_slot_unique').on(table.slotId), index('lesson_bookings_student_id_idx').on(table.studentId)])

export const notificationDeliveries = pgTable('notification_deliveries', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  bookingId: integer('booking_id').references(() => lessonBookings.id, { onDelete: 'set null' }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  channel: varchar('channel', { length: 20 }).notNull(),
  event: varchar('event', { length: 64 }).notNull(),
  status: notificationDeliveryStatus('status').notNull(),
  provider: varchar('provider', { length: 64 }).notNull(),
  failureCode: varchar('failure_code', { length: 64 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('notification_deliveries_booking_id_idx').on(table.bookingId),
  index('notification_deliveries_user_id_idx').on(table.userId),
  index('notification_deliveries_created_at_idx').on(table.createdAt),
])

export const leadStages = pgTable('lead_stages', {
  code: leadStatus('code').primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  position: integer('position').notNull().unique(),
  description: text('description').notNull(),
  enrolled: boolean('enrolled').notNull().default(false),
})

export const leadStageTransitions = pgTable('lead_stage_transitions', {
  fromStage: leadStatus('from_stage').notNull().references(() => leadStages.code),
  toStage: leadStatus('to_stage').notNull().references(() => leadStages.code),
  kind: varchar('kind', { length: 16 }).notNull(),
}, (table) => [primaryKey({ columns: [table.fromStage, table.toStage, table.kind] })])

export const plans = pgTable('plans', {
  id: serial('id').primaryKey(),
  name: varchar('name', {length:120}).notNull(),
  kind: varchar('kind', {length:16}).notNull(),
  periodMonths: integer('period_months'),
  lessonsPerWeek: integer('lessons_per_week'),
  hoursPerWeek: numeric('hours_per_week', {precision:5,scale:2}),
  maxLessonMinutes: integer('max_lesson_minutes').notNull().default(60),
  priceCents: integer('price_cents'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', {withTimezone:true}).notNull().defaultNow(),
})
export const studentPlans = pgTable('student_plans', {
  userId: integer('user_id').primaryKey().references(() => users.id, {onDelete:'restrict'}),
  planId: integer('plan_id').notNull().references(() => plans.id, {onDelete:'restrict'}),
  snapshot: jsonb('snapshot').notNull(),
  assignedBy: integer('assigned_by').references(() => users.id, {onDelete:'set null'}),
  assignedAt: timestamp('assigned_at', {withTimezone:true}).notNull().defaultNow(),
})
export const planAudit = pgTable('plan_audit', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  planId: integer('plan_id').notNull().references(() => plans.id, {onDelete:'restrict'}),
  adminId: integer('admin_id').references(() => users.id, {onDelete:'set null'}),
  previousData: jsonb('previous_data'),newData: jsonb('new_data').notNull(),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
})

export const leads = pgTable('leads', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  email: varchar('email', { length: 320 }).notNull(),
  phone: varchar('phone', { length: 32 }).notNull(),
  source: leadSource('source').notNull(),
  selectedPlanId: integer('selected_plan_id').references(() => plans.id, {onDelete:'restrict'}),
  utmSource: varchar('utm_source', { length: 200 }),
  utmMedium: varchar('utm_medium', { length: 200 }),
  utmCampaign: varchar('utm_campaign', { length: 200 }),
  status: leadStatus('status').notNull().default('NEW').references(() => leadStages.code),
  messageConsent: boolean('message_consent').notNull().default(false),
  messageConsentEmailHash: varchar('message_consent_email_hash', {length:64}),
  messageConsentAt: timestamp('message_consent_at', {withTimezone:true}),
  messageConsentReason: text('message_consent_reason'),
  messageConsentBy: integer('message_consent_by').references(() => users.id, {onDelete:'set null'}),
  messageUnsubscribedAt: timestamp('message_unsubscribed_at', {withTimezone:true}),
  convertedUserId: integer('converted_user_id').references(() => users.id, { onDelete: 'set null' }),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
  trialCompletedAt: timestamp('trial_completed_at', { withTimezone: true }),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('leads_email_unique').on(table.email),
  uniqueIndex('leads_converted_user_unique').on(table.convertedUserId),
  index('leads_status_idx').on(table.status),
  index('leads_source_idx').on(table.source),
  index('leads_created_at_idx').on(table.createdAt),
])

export const leadPlanHistory = pgTable('lead_plan_history', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  leadId: integer('lead_id').notNull().references(() => leads.id, {onDelete:'restrict'}),
  previousPlanId: integer('previous_plan_id').references(() => plans.id, {onDelete:'restrict'}),
  newPlanId: integer('new_plan_id').references(() => plans.id, {onDelete:'restrict'}),
  planName: varchar('plan_name', {length:120}),assignedToStudent: boolean('assigned_to_student').notNull().default(false),
  adminId: integer('admin_id').references(() => users.id, {onDelete:'set null'}),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
})

export const leadStatusChanges = pgTable('lead_status_changes', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  leadId: integer('lead_id').notNull().references(() => leads.id, { onDelete: 'restrict' }),
  previousStatus: leadStatus('previous_status').notNull(),
  newStatus: leadStatus('new_status').notNull(),
  changedBy: integer('changed_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  reason: text('reason').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('lead_status_changes_lead_id_idx').on(table.leadId),
  index('lead_status_changes_changed_by_idx').on(table.changedBy),
  index('lead_status_changes_changed_at_idx').on(table.changedAt),
])

export const leadStageHistory = pgTable('lead_stage_history', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  leadId: integer('lead_id').notNull().references(() => leads.id, { onDelete: 'restrict' }),
  previousStatus: leadStatus('previous_status'),
  newStatus: leadStatus('new_status').notNull(),
  origin: varchar('origin', { length: 32 }).notNull(),
  changedBy: integer('changed_by').references(() => users.id, { onDelete: 'set null' }),
  reason: text('reason'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('lead_stage_history_lead_id_idx').on(table.leadId, table.id)])

export const leadStageAutomations = pgTable('lead_stage_automations', {
  stage: leadStatus('stage').primaryKey().references(() => leadStages.code),
  enabled: boolean('enabled').notNull().default(false),
  channel: varchar('channel', {length:20}).notNull().default('EMAIL'),
  subject: varchar('subject', {length:200}).notNull().default(''),
  body: text('body').notNull().default(''),
  updatedBy: integer('updated_by').references(() => users.id, {onDelete:'set null'}),
  updatedAt: timestamp('updated_at', {withTimezone:true}).notNull().defaultNow(),
})
export const leadAutomationAudit = pgTable('lead_automation_audit', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  stage: leadStatus('stage').notNull().references(() => leadStages.code),
  adminId: integer('admin_id').references(() => users.id, {onDelete:'set null'}),
  enabled: boolean('enabled').notNull(),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
})
export const leadMessageConsentAudit = pgTable('lead_message_consent_audit', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  leadId: integer('lead_id').notNull().references(() => leads.id, {onDelete:'restrict'}),
  actorId: integer('actor_id').references(() => users.id, {onDelete:'set null'}),
  consent: boolean('consent').notNull(),
  source: varchar('source', {length:16}).notNull(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
})
export const leadStageDeliveries = pgTable('lead_stage_deliveries', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  planName: varchar('plan_name', {length:120}),
  historyId: bigint('history_id', {mode:'number'}).notNull().unique().references(() => leadStageHistory.id, {onDelete:'restrict'}),
  leadId: integer('lead_id').notNull().references(() => leads.id, {onDelete:'restrict'}),
  stage: leadStatus('stage').notNull().references(() => leadStages.code),
  channel: varchar('channel', {length:20}).notNull(),
  subject: varchar('subject', {length:200}).notNull(),
  body: text('body').notNull(),
  status: varchar('status', {length:16}).notNull().default('PENDING'),
  provider: varchar('provider', {length:64}).notNull().default('resend'),
  failureCode: varchar('failure_code', {length:64}),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
  processedAt: timestamp('processed_at', {withTimezone:true}),
})

export const billingSettings = pgTable('billing_settings', {
  id: integer('id').primaryKey().default(1), enabled: boolean('enabled').notNull().default(false),
  pixKey: varchar('pix_key', {length:200}),followupIntervalDays: integer('followup_interval_days'),
  updatedBy: integer('updated_by').references(() => users.id, {onDelete:'set null'}),
  updatedAt: timestamp('updated_at', {withTimezone:true}).notNull().defaultNow(),
})
export const billingInvoices = pgTable('billing_invoices', {
  id: serial('id').primaryKey(),userId: integer('user_id').notNull().references(() => users.id, {onDelete:'restrict'}),
  planId: integer('plan_id').notNull().references(() => plans.id, {onDelete:'restrict'}),
  planName: varchar('plan_name', {length:120}).notNull(),dueDate: date('due_date').notNull(),amountCents: integer('amount_cents').notNull(),
  createdBy: integer('created_by').references(() => users.id, {onDelete:'set null'}),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
  paidAt: timestamp('paid_at', {withTimezone:true}),paidBy: integer('paid_by').references(() => users.id, {onDelete:'set null'}),
  paymentNote: varchar('payment_note', {length:500}),delinquentAt: timestamp('delinquent_at', {withTimezone:true}),
},table=>[unique('billing_invoices_user_due_unique').on(table.userId,table.dueDate)])
export const billingEvents = pgTable('billing_events', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  invoiceId: integer('invoice_id').notNull().references(() => billingInvoices.id, {onDelete:'restrict'}),
  kind: varchar('kind', {length:16}).notNull(),attempt: integer('attempt').notNull().default(0),eventDate: date('event_date').notNull(),
  channel: varchar('channel', {length:16}).notNull().default('EMAIL'),status: varchar('status', {length:16}).notNull().default('PENDING'),
  failureCode: varchar('failure_code', {length:64}),processedAt: timestamp('processed_at', {withTimezone:true}),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
},table=>[unique('billing_events_invoice_kind_attempt_unique').on(table.invoiceId,table.kind,table.attempt)])
export const billingAudit = pgTable('billing_audit', {
  id: bigint('id', {mode:'number'}).primaryKey().generatedAlwaysAsIdentity(),
  invoiceId: integer('invoice_id').references(() => billingInvoices.id, {onDelete:'restrict'}),
  adminId: integer('admin_id').references(() => users.id, {onDelete:'set null'}),
  action: varchar('action', {length:16}).notNull(),details: jsonb('details').notNull(),
  createdAt: timestamp('created_at', {withTimezone:true}).notNull().defaultNow(),
})

export const analyticsEvents = pgTable('analytics_events', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  eventName: varchar('event_name', { length: 64 }).notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
  sessionId: varchar('session_id', { length: 128 }),
  path: varchar('path', { length: 2048 }),
  utmSource: varchar('utm_source', { length: 200 }),
  utmMedium: varchar('utm_medium', { length: 200 }),
  utmCampaign: varchar('utm_campaign', { length: 200 }),
  metadata: jsonb('metadata').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('analytics_events_name_created_idx').on(table.eventName, table.createdAt),
  index('analytics_events_created_at_idx').on(table.createdAt),
  index('analytics_events_user_id_idx').on(table.userId),
  index('analytics_events_lead_id_idx').on(table.leadId),
  index('analytics_events_session_id_idx').on(table.sessionId),
])

export type UserRole = (typeof userRole.enumValues)[number]
export type SlotStatus = (typeof lessonSlotStatus.enumValues)[number]
export type LessonType = (typeof lessonType.enumValues)[number]
export type LeadStatus = (typeof leadStatus.enumValues)[number]
export type LeadSource = (typeof leadSource.enumValues)[number]
