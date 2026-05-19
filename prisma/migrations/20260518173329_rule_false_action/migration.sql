-- AlterTable
ALTER TABLE "Rule" ADD COLUMN     "falseActionId" TEXT;

-- CreateIndex
CREATE INDEX "Rule_falseActionId_idx" ON "Rule"("falseActionId");

-- AddForeignKey
ALTER TABLE "Rule" ADD CONSTRAINT "Rule_falseActionId_fkey" FOREIGN KEY ("falseActionId") REFERENCES "Action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
