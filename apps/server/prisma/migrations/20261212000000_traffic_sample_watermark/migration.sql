ALTER TABLE "TrafficCursor" ADD COLUMN "generation" BIGINT;

CREATE TABLE "TrafficSampleWatermark" (
    "nodeId" TEXT NOT NULL PRIMARY KEY,
    "generation" BIGINT NOT NULL,
    "kernelInstanceId" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    CONSTRAINT "TrafficSampleWatermark_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
