import { defineTable } from "@harness/sqlite";

export const sessionImagesTable = defineTable(`
CREATE TABLE session_images (
  session_id TEXT NOT NULL,
  image_id TEXT NOT NULL,
  PRIMARY KEY (session_id, image_id)
);
`);
