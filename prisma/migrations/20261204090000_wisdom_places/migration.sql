-- Wisdom becomes one shared map of places (see the Place model in schema.prisma).

-- CreateTable
CREATE TABLE "place_categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "emoji" TEXT,
    "color" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "places" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameZh" TEXT,
    "address" TEXT,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "amapId" TEXT,
    "categoryId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "places_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_notes" (
    "id" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "place_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_note_votes" (
    "id" TEXT NOT NULL,
    "noteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_note_votes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_handoffs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "payload" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_handoffs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "place_categories_key_key" ON "place_categories"("key");

-- CreateIndex
CREATE UNIQUE INDEX "places_amapId_key" ON "places"("amapId");

-- CreateIndex
CREATE INDEX "places_categoryId_idx" ON "places"("categoryId");

-- CreateIndex
CREATE INDEX "place_notes_authorId_idx" ON "place_notes"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "place_notes_placeId_authorId_key" ON "place_notes"("placeId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "place_note_votes_noteId_userId_key" ON "place_note_votes"("noteId", "userId");

-- CreateIndex
CREATE INDEX "place_handoffs_userId_idx" ON "place_handoffs"("userId");

-- AddForeignKey
ALTER TABLE "place_categories" ADD CONSTRAINT "place_categories_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "places" ADD CONSTRAINT "places_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "place_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "places" ADD CONSTRAINT "places_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_notes" ADD CONSTRAINT "place_notes_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "places"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_notes" ADD CONSTRAINT "place_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_note_votes" ADD CONSTRAINT "place_note_votes_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "place_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_note_votes" ADD CONSTRAINT "place_note_votes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_handoffs" ADD CONSTRAINT "place_handoffs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Starter categories. Their ids are fixed so the code (and widget settings) can refer to them.
INSERT INTO "place_categories" ("id", "name", "key", "emoji", "color") VALUES
  ('cat_food',       'Food',        'food',        '🍜', '#c2410c'),
  ('cat_coffee',     'Coffee',      'coffee',      '☕', '#92400e'),
  ('cat_nightlife',  'Nightlife',   'nightlife',   '🌙', '#7c3aed'),
  ('cat_activities', 'Activities',  'activities',  '🎳', '#0369a1'),
  ('cat_shopping',   'Shopping',    'shopping',    '🛍️', '#be185d'),
  ('cat_study',      'Study spots', 'study spots', '📚', '#a16207'),
  ('cat_nature',     'Nature',      'nature',      '🌿', '#15803d'),
  ('cat_travel',     'Travel',      'travel',      '🚄', '#0f766e'),
  ('cat_other',      'Other',       'other',       '📍', '#52525b');

-- Copy the old topic boards over. Every recommendation that had a map pin becomes a place (recommendations
-- for the same spot, same name within ~10 m, share one place), its description becomes that person's note,
-- and its up-votes become thumbs-up. The topic's category picks the place's category. Recommendations with
-- no pin can't go on a map, so they stay only in the old tables.
CREATE TEMP TABLE "_rec_place" AS
SELECT r."id" AS rec_id,
       first_value(r."id") OVER w AS first_rec_id,
       r."authorId", r."createdAt",
       CASE t."category"
         WHEN 'FOOD' THEN 'cat_food'
         WHEN 'NIGHTLIFE' THEN 'cat_nightlife'
         WHEN 'ACTIVITIES' THEN 'cat_activities'
         WHEN 'TRAVEL' THEN 'cat_travel'
         WHEN 'STUDY' THEN 'cat_study'
         WHEN 'BEAUTY_NATURE' THEN 'cat_nature'
         ELSE 'cat_other'
       END AS category_id
FROM "wisdom_recommendations" r
JOIN "wisdom_topics" t ON t."id" = r."topicId"
WHERE r."lat" IS NOT NULL AND r."lng" IS NOT NULL
WINDOW w AS (
  PARTITION BY lower(btrim(r."placeName")), round(r."lat"::numeric, 4), round(r."lng"::numeric, 4)
  ORDER BY r."createdAt", r."id"
);

INSERT INTO "places" ("id", "name", "address", "lat", "lng", "categoryId", "createdById", "createdAt")
SELECT 'wp_' || r."id", btrim(r."placeName"), COALESCE(r."address", r."location"), r."lat", r."lng",
       m.category_id, r."authorId", r."createdAt"
FROM "_rec_place" m
JOIN "wisdom_recommendations" r ON r."id" = m.rec_id
WHERE m.rec_id = m.first_rec_id;

-- One note per person per place: if someone recommended the same spot twice, keep their newest words.
INSERT INTO "place_notes" ("id", "placeId", "authorId", "body", "createdAt", "updatedAt")
SELECT DISTINCT ON (m.first_rec_id, m."authorId")
       'wn_' || r."id", 'wp_' || m.first_rec_id, r."authorId", r."description", r."createdAt", r."createdAt"
FROM "_rec_place" m
JOIN "wisdom_recommendations" r ON r."id" = m.rec_id
ORDER BY m.first_rec_id, m."authorId", r."createdAt" DESC, r."id" DESC;

INSERT INTO "place_note_votes" ("id", "noteId", "userId")
SELECT 'wv_' || v."id", n."id", v."userId"
FROM "wisdom_votes" v
JOIN "_rec_place" m ON m.rec_id = v."recommendationId"
JOIN "place_notes" n ON n."placeId" = 'wp_' || m.first_rec_id AND n."authorId" = m."authorId"
WHERE v."value" > 0 AND v."userId" <> n."authorId"
ON CONFLICT ("noteId", "userId") DO NOTHING;

DROP TABLE "_rec_place";
