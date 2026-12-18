-- When a verification was submitted through this link. A link that was used answers
-- "submitted" to the page that holds it; a link that was only revoked answers nothing.
ALTER TABLE "WorkflowRuntimeDataToken" ADD COLUMN "usedAt" TIMESTAMP(3);
