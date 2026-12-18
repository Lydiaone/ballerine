-- Who looked at or deleted a verification, and when. No foreign keys: an entry outlives the
-- verification it is about, and holds ids only.
CREATE TABLE "VerificationAuditEvent" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "verificationId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VerificationAuditEvent_verificationId_createdAt_idx" ON "VerificationAuditEvent"("verificationId", "createdAt");

CREATE INDEX "VerificationAuditEvent_projectId_createdAt_idx" ON "VerificationAuditEvent"("projectId", "createdAt");

CREATE INDEX "VerificationAuditEvent_actorId_createdAt_idx" ON "VerificationAuditEvent"("actorId", "createdAt");
