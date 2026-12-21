export function beginStageWork(stage, author, at = new Date()) {
  const timestamp = at.toISOString();
  if (!stage.startedAt) stage.startedAt = timestamp;
  if (!Array.isArray(stage.workSessions)) stage.workSessions = [];
  stage.workSessions.push({ startedAt: timestamp, endedAt: null, startedBy: author, endedBy: null });
}

export function endStageWork(stage, author, at = new Date()) {
  const sessions = Array.isArray(stage.workSessions) ? stage.workSessions : [];
  const activeSession = [...sessions].reverse().find((session) => !session.endedAt);
  if (activeSession) {
    activeSession.endedAt = at.toISOString();
    activeSession.endedBy = author;
  }
}
