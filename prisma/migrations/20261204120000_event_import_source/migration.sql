-- Events copied in from the DKU Event Calendar (calendar.dukekunshan.edu.cn) remember where they came from,
-- so the daily import can update them in place instead of duplicating them.

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "source" TEXT,
ADD COLUMN     "sourceId" TEXT,
ADD COLUMN     "sourceUrl" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "events_source_sourceId_key" ON "events"("source", "sourceId");
