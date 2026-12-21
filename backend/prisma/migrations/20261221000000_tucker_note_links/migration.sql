-- AlterTable
ALTER TABLE "Note" ADD COLUMN     "tuckerLinkId" TEXT;

-- CreateTable
CREATE TABLE "TuckerNoteLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "revision" TEXT,
    "path" TEXT,
    "metadata" JSONB,
    "trashed" BOOLEAN NOT NULL DEFAULT false,
    "version" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TuckerNoteLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TuckerNoteLink_sourceId_idx" ON "TuckerNoteLink"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "TuckerNoteLink_userId_sourceId_key" ON "TuckerNoteLink"("userId", "sourceId");

-- CreateIndex
CREATE INDEX "Note_tuckerLinkId_idx" ON "Note"("tuckerLinkId");

-- AddForeignKey
ALTER TABLE "TuckerNoteLink" ADD CONSTRAINT "TuckerNoteLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_tuckerLinkId_fkey" FOREIGN KEY ("tuckerLinkId") REFERENCES "TuckerNoteLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;
