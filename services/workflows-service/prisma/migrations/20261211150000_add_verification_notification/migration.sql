-- One row per change of a verification's status. The row is written in the transaction that
-- changes the status and is sent to the product's webhook afterwards, so a status that was
-- stored is never left unannounced, and a delivery that failed can be seen here.
CREATE TABLE "VerificationNotification" (
    "id" TEXT NOT NULL,
    "workflowRuntimeDataId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "details" JSONB,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerificationNotification_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VerificationNotification_state_nextAttemptAt_idx" ON "VerificationNotification"("state", "nextAttemptAt");

CREATE INDEX "VerificationNotification_workflowRuntimeDataId_createdAt_idx" ON "VerificationNotification"("workflowRuntimeDataId", "createdAt");

ALTER TABLE "VerificationNotification" ADD CONSTRAINT "VerificationNotification_workflowRuntimeDataId_fkey" FOREIGN KEY ("workflowRuntimeDataId") REFERENCES "WorkflowRuntimeData"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VerificationNotification" ADD CONSTRAINT "VerificationNotification_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
