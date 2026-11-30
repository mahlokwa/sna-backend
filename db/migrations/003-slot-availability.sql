-- Additive: absence of an override means ON. Existing bookings/statuses are untouched.
-- The legacy staff.booking_enabled column is retained for rollback, but no longer used.
CREATE TABLE IF NOT EXISTS instructor_slot_availability (
  instructor_id BIGINT NOT NULL,
  lesson_date DATE NOT NULL,
  start_time TIME NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (instructor_id, lesson_date, start_time)
) ENGINE=InnoDB;
