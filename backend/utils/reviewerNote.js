'use strict';

// Visible marker at the top of every AI-generated draft. The sanitizer strips class and data
// attributes, so the text itself is the marker. The generator and the publish guard share it.
const REVIEWER_NOTE_MARKER = 'REVIEWER NOTE (delete before publishing)';

const MARKER_RE = new RegExp(
  REVIEWER_NOTE_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
  'i'
);

const hasReviewerNote = (html) => typeof html === 'string' && MARKER_RE.test(html);

module.exports = { REVIEWER_NOTE_MARKER, hasReviewerNote };
