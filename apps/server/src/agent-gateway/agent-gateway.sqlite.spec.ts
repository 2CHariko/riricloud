import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as TelemetryPrismaClient } from '@prisma/telemetry-client';
import { AgentService } from './agent-gateway.service';
import { decodeTrafficSampleHeader } from './traffic-sample';

describe('AgentService SQLite traffic accounting', () => {
  jest.setTimeout(120_000);

  let tempDir: string;
  let prisma: PrismaClient;
  let telemetryPrisma: TelemetryPrismaClient;
  let service: AgentService;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'riricloud-traffic-'));
    const databasePath = join(tempDir, 'integration.db');
    const databaseUrl = `file:${databasePath.replaceAll('\\', '/')}`;
    const telemetryDatabasePath = join(tempDir, 'telemetry.db');
    const telemetryDatabaseUrl = `file:${telemetryDatabasePath.replaceAll('\\', '/')}`;

    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    telemetryPrisma = new TelemetryPrismaClient({ datasources: { db: { url: telemetryDatabaseUrl } } });
    await prisma.$connect();
    await telemetryPrisma.$connect();
    await createMinimalTrafficSchema();
    await prisma.node.create({
      data: { id: 'node-1', name: 'integration node', serverHost: '127.0.0.1', agentToken: 'token-1' }
    });
    await prisma.user.create({
      data: {
        id: 'user-1',
        email: 'integration@example.com',
        passwordHash: 'hash',
        uuid: 'user-uuid-1',
        trafficLimitBytes: 9_000_000_000_000_000_000n
      }
    });
    await prisma.user.create({
      data: {
        id: 'rollback-user',
        email: 'rollback@example.com',
        passwordHash: 'hash',
        uuid: 'rollback-credential',
        trafficLimitBytes: 1_000_000n
      }
    });
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "TrafficCursor_rollback_test"
      BEFORE INSERT ON "TrafficCursor"
      WHEN NEW."credential" = 'rollback-credential'
      BEGIN
        SELECT RAISE(ABORT, 'forced traffic cursor failure');
      END;
    `);
    service = new AgentService(prisma as never, undefined, undefined, telemetryPrisma as never);
  });

  async function createMinimalTrafficSchema() {
    const statements = [
      `CREATE TABLE "Node" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "serverHost" TEXT NOT NULL,
        "reachability" TEXT NOT NULL DEFAULT 'PUBLIC',
        "isLocal" BOOLEAN NOT NULL DEFAULT 0,
        "configOverride" TEXT,
        "singboxLogMode" TEXT NOT NULL DEFAULT 'NORMAL',
        "singboxLogModeUntil" DATETIME,
        "agentToken" TEXT NOT NULL,
        "agentTokenHash" TEXT,
        "communicationMode" TEXT NOT NULL DEFAULT 'WS',
        "pollIntervalSecs" INTEGER NOT NULL DEFAULT 15,
        "status" TEXT NOT NULL DEFAULT 'OFFLINE',
        "lastSeenAt" DATETIME,
        "cpuUsage" REAL,
        "memoryUsage" REAL,
        "bandwidthRate" REAL,
        "uploadRate" REAL,
        "downloadRate" REAL,
        "kernelRunning" BOOLEAN,
        "configError" TEXT,
        "lastProbeResult" TEXT,
        "agentVersion" TEXT,
        "agentProtocolVersion" INTEGER,
        "capabilitiesJson" TEXT NOT NULL DEFAULT '[]',
        "currentAgentAssetId" TEXT,
        "currentSingboxAssetId" TEXT,
        "osArch" TEXT,
        "kernelVersion" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE "User" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "uid" INTEGER,
        "nickname" TEXT,
        "email" TEXT NOT NULL,
        "emailVerifiedAt" DATETIME,
        "subscriptionEmailNotificationsEnabled" BOOLEAN NOT NULL DEFAULT true,
        "passwordHash" TEXT NOT NULL,
        "role" TEXT NOT NULL DEFAULT 'USER',
        "balance" INTEGER NOT NULL DEFAULT 0,
        "trafficLimitBytes" BIGINT NOT NULL DEFAULT 0,
        "trafficUsedBytes" BIGINT NOT NULL DEFAULT 0,
        "expireAt" DATETIME,
        "deviceLimit" INTEGER,
        "subscriptionToken" TEXT NOT NULL,
        "uuid" TEXT NOT NULL,
        "password" TEXT,
        "isActive" BOOLEAN NOT NULL DEFAULT 1,
        "sessionVersion" INTEGER NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "planPurchaseIdentityId" TEXT
      )`,
      `CREATE TABLE "Line" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "entryNodeId" TEXT NOT NULL,
        "landingNodeId" TEXT,
        "type" TEXT NOT NULL DEFAULT 'DIRECT',
        "relayMode" TEXT,
        "allowLanAccess" BOOLEAN NOT NULL DEFAULT 0,
        "landingEndpointOverrideEnabled" BOOLEAN NOT NULL DEFAULT 0,
        "landingServerHost" TEXT,
        "landingServerPort" INTEGER,
        "tunnelType" TEXT,
        "tunnelPort" INTEGER,
        "tunnelSecret" TEXT,
        "trafficRate" REAL NOT NULL DEFAULT 1,
        "status" TEXT NOT NULL DEFAULT 'ACTIVE',
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE "Plan" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "durationDays" INTEGER NOT NULL,
        "trafficResetMode" TEXT NOT NULL DEFAULT 'NONE',
        "deviceLimit" INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE "Subscription" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "planId" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'ACTIVE',
        "trafficLimitBytes" BIGINT NOT NULL DEFAULT 0,
        "trafficUsedBytes" BIGINT NOT NULL DEFAULT 0,
        "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "expireAt" DATETIME,
        "subscriptionToken" TEXT NOT NULL,
        "canceledAt" DATETIME,
        "trafficPeriodStartAt" DATETIME,
        "planSnapshotJson" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("planId") REFERENCES "Plan" ("id") ON DELETE RESTRICT,
        FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE
      )`,
      `CREATE TABLE "TrafficLog" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "nodeId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "lineId" TEXT,
        "proxyKeyId" TEXT,
        "upload" BIGINT NOT NULL DEFAULT 0,
        "download" BIGINT NOT NULL DEFAULT 0,
        "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("nodeId") REFERENCES "Node" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("lineId") REFERENCES "Line" ("id") ON DELETE SET NULL
      )`,
      `CREATE TABLE "TrafficHourlyMetric" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bucketStart" DATETIME NOT NULL,
        "nodeId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "lineId" TEXT NOT NULL DEFAULT '',
        "proxyKeyId" TEXT NOT NULL DEFAULT '',
        "upload" BIGINT NOT NULL DEFAULT 0,
        "download" BIGINT NOT NULL DEFAULT 0,
        "billedBytes" BIGINT NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE UNIQUE INDEX "TrafficHourlyMetric_bucketStart_nodeId_userId_lineId_proxyKeyId_key" ON "TrafficHourlyMetric" ("bucketStart", "nodeId", "userId", "lineId", "proxyKeyId")`,
      `CREATE TABLE "TrafficCursor" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "nodeId" TEXT NOT NULL,
        "credential" TEXT NOT NULL,
        "uploadTotal" BIGINT NOT NULL DEFAULT 0,
        "downloadTotal" BIGINT NOT NULL DEFAULT 0,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("nodeId") REFERENCES "Node" ("id") ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX "TrafficCursor_nodeId_credential_key" ON "TrafficCursor" ("nodeId", "credential")`
    ];
    for (const statement of statements) {
      await prisma.$executeRawUnsafe(statement);
    }
    const migration = await readFile(join(__dirname, '../../prisma/migrations/20261212000000_traffic_sample_watermark/migration.sql'), 'utf8');
    for (const statement of migration.split(';').map((part) => part.trim()).filter(Boolean)) {
      await prisma.$executeRawUnsafe(statement);
    }
    await telemetryPrisma.$executeRawUnsafe(`
      CREATE TABLE "TrafficHourlyMetric" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bucketStart" DATETIME NOT NULL,
        "nodeId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "lineId" TEXT NOT NULL DEFAULT '',
        "proxyKeyId" TEXT NOT NULL DEFAULT '',
        "upload" BIGINT NOT NULL DEFAULT 0,
        "download" BIGINT NOT NULL DEFAULT 0,
        "billedBytes" BIGINT NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await telemetryPrisma.$executeRawUnsafe(`
      CREATE UNIQUE INDEX "TrafficHourlyMetric_bucketStart_nodeId_userId_lineId_proxyKeyId_key" ON "TrafficHourlyMetric" ("bucketStart", "nodeId", "userId", "lineId", "proxyKeyId")
    `);
  }

  afterAll(async () => {
    await service?.onModuleDestroy();
    await prisma?.$disconnect();
    await telemetryPrisma?.$disconnect();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('真实 SQLite 能幂等处理大整数累计快照和并发重复快照', async () => {
    const firstUpload = 9_007_199_254_740_993n;
    const firstDownload = 9_007_199_254_740_994n;
    await service.handleHeartbeat('node-1', {
      protocolVersion: 2,
      cpuUsage: 1,
      memoryUsage: 2,
      bandwidthRate: 3,
      trafficSnapshots: [{ userUuid: 'user-uuid-1', uploadTotal: firstUpload.toString(), downloadTotal: firstDownload.toString() }]
    });

    await service.handleHeartbeat('node-1', {
      protocolVersion: 2,
      cpuUsage: 1,
      memoryUsage: 2,
      bandwidthRate: 3,
      trafficSnapshots: [{ userUuid: 'user-uuid-1', uploadTotal: (firstUpload + 5n).toString(), downloadTotal: (firstDownload + 7n).toString() }]
    });

    await Promise.all(Array.from({ length: 12 }, () => service.handleHeartbeat('node-1', {
      protocolVersion: 2,
      cpuUsage: 1,
      memoryUsage: 2,
      bandwidthRate: 3,
      trafficSnapshots: [{ userUuid: 'user-uuid-1', uploadTotal: (firstUpload + 105n).toString(), downloadTotal: (firstDownload + 107n).toString() }]
    })));

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 'user-1' } });
    const cursor = await prisma.trafficCursor.findUniqueOrThrow({ where: { nodeId_credential: { nodeId: 'node-1', credential: 'user-uuid-1' } } });
    await service.flushTrafficHourlyMetrics();
    const metrics = await telemetryPrisma.trafficHourlyMetric.findMany({ where: { nodeId: 'node-1', userId: 'user-1' } });
    const metricsWithRange = await telemetryPrisma.trafficHourlyMetric.findMany({
      where: {
        nodeId: 'node-1',
        userId: 'user-1',
        bucketStart: {
          gte: new Date(Date.now() - 24 * 3600 * 1000),
          lt: new Date(Date.now() + 24 * 3600 * 1000)
        }
      }
    });

    expect(user.trafficUsedBytes).toBe(firstUpload + firstDownload + 12n + 200n);
    expect(cursor.uploadTotal).toBe(firstUpload + 105n);
    expect(cursor.downloadTotal).toBe(firstDownload + 107n);
    expect(metrics).toHaveLength(1);
    expect(metricsWithRange).toHaveLength(1);
    expect(metrics[0].upload).toBe(firstUpload + 5n + 100n);
    expect(metrics[0].download).toBe(firstDownload + 7n + 100n);
    expect(metrics[0].billedBytes).toBe(firstUpload + firstDownload + 12n + 200n);
  });

  it('旧版累计快照乱序 100 → 90 → 110 时物理流量与配额只计 110 字节', async () => {
    await prisma.user.create({
      data: { id: 'late-user', email: 'late@example.com', passwordHash: 'hash', uuid: 'late-user', trafficLimitBytes: 1000n }
    });
    for (const uploadTotal of ['100', '90', '110']) {
      await service.handleHeartbeat('node-1', {
        protocolVersion: 2, cpuUsage: 0, memoryUsage: 0, bandwidthRate: 0,
        trafficSnapshots: [{ userUuid: 'late-user', uploadTotal, downloadTotal: '0' }]
      });
    }
    await service.flushTrafficHourlyMetrics();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: 'late-user' } })).trafficUsedBytes).toBe(110n);
    expect((await telemetryPrisma.trafficHourlyMetric.findFirstOrThrow({ where: { userId: 'late-user' } })).upload).toBe(110n);
  });

  it('升级建立基线，重启确认新代，旧代与跨传输重放不能倒退账务水位', async () => {
    await prisma.node.create({ data: { id: 'marked', name: 'marked', serverHost: '127.0.0.1', agentToken: 'marked' } });
    await prisma.user.create({
      data: { id: 'marked-user', email: 'marked@example.com', passwordHash: 'hash', uuid: 'marked-user', trafficLimitBytes: 10000n }
    });
    const report = (uploadTotal: string, downloadTotal: string, trafficSample?: unknown, transport: 'WS' | 'HTTP' = 'WS', agent = service) =>
      agent.handleHeartbeat('marked', {
        protocolVersion: 2, cpuUsage: 0, memoryUsage: 0, bandwidthRate: 0, trafficSample,
        trafficSnapshots: [{ userUuid: 'marked-user', uploadTotal, downloadTotal }]
      }, transport);
    const sample = (generation: string, sequence: string, kernelInstanceId: string) => ({ generation, sequence, kernelInstanceId });
    await report('100', '10');
    await report('90', '3', sample('1', '1', 'FIRST'));
    await report('110', '5', decodeTrafficSampleHeader('1.3.FIRST'), 'HTTP');
    await report('100', '4', sample('1', '2', 'FIRST'));
    await report('999', '999', decodeTrafficSampleHeader('1.3.FIRST'), 'HTTP');
    await report('105', '8', sample('1', '4', 'FIRST'));
    await report('5', '15', sample('2', '1', 'SECOND')); // 新代次首值一低一高。
    await report('999', '999', sample('1', '99', 'FIRST'));
    await service.flushTrafficHourlyMetrics();
    const recovered = new AgentService(prisma as never, undefined, undefined, telemetryPrisma as never);
    try {
      await report('999', '999', undefined, 'WS', recovered);
      await report('999', '999', decodeTrafficSampleHeader('invalid'), 'HTTP', recovered);
      await report('999', '999', sample('2', '7', 'OTHER'), 'WS', recovered);
      await report('8', '16', decodeTrafficSampleHeader('2.2.SECOND'), 'HTTP', recovered);
      await recovered.flushTrafficHourlyMetrics();
      expect(await prisma.trafficSampleWatermark.findUniqueOrThrow({ where: { nodeId: 'marked' } })).toMatchObject({
        generation: 2n, sequence: 2n, kernelInstanceId: 'SECOND'
      });
      expect((await prisma.user.findUniqueOrThrow({ where: { id: 'marked-user' } })).trafficUsedBytes).toBe(159n);
      expect(await telemetryPrisma.trafficHourlyMetric.findFirstOrThrow({ where: { nodeId: 'marked' } })).toMatchObject({
        upload: 128n, download: 31n, billedBytes: 159n
      });
    } finally {
      await recovered.onModuleDestroy();
    }
  });

  it('账务事务失败时 TrafficHourlyMetric、配额和游标全部回滚', async () => {
    await expect(service.handleHeartbeat('node-1', {
      protocolVersion: 2,
      cpuUsage: 1,
      memoryUsage: 2,
      bandwidthRate: 3,
      trafficSample: { generation: '1', sequence: '1', kernelInstanceId: 'ROLLBACK' },
      trafficSnapshots: [{ userUuid: 'rollback-credential', uploadTotal: '10', downloadTotal: '20' }]
    })).rejects.toThrow('forced traffic cursor failure');

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 'rollback-user' } });
    const cursor = await prisma.trafficCursor.findUnique({ where: { nodeId_credential: { nodeId: 'node-1', credential: 'rollback-credential' } } });
    await service.flushTrafficHourlyMetrics();
    const metrics = await telemetryPrisma.trafficHourlyMetric.findMany({ where: { nodeId: 'node-1', userId: 'rollback-user' } });

    expect(user.trafficUsedBytes).toBe(0n);
    expect(cursor).toBeNull();
    expect(await prisma.trafficSampleWatermark.findUnique({ where: { nodeId: 'node-1' } })).toBeNull();
    expect(metrics).toHaveLength(0);
    await service.onModuleDestroy();
  });

  it('积压时空心跳保留较新快照，跨代次的快照分别结算', async () => {
    await prisma.node.create({ data: { id: 'queued', name: 'queued', serverHost: '127.0.0.1', agentToken: 'queued' } });
    await prisma.user.create({
      data: { id: 'queued-user', email: 'queued@example.com', passwordHash: 'hash', uuid: 'queued-user', trafficLimitBytes: 10000n }
    });
    const agent = new AgentService(prisma as never, undefined, undefined, telemetryPrisma as never);
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const internals = agent as unknown as { enqueueAgentWrite: (label: string, write: () => Promise<void>) => Promise<void> };
    const hold = internals.enqueueAgentWrite('fixture-barrier', () => barrier);
    const report = (generation: string, sequence: string, uploadTotal?: string) => agent.handleHeartbeat('queued', {
      protocolVersion: 2, cpuUsage: 0, memoryUsage: 0, bandwidthRate: 0,
      trafficSample: uploadTotal ? { generation, sequence, kernelInstanceId: generation === '1' ? 'FIRST' : 'SECOND' } : undefined,
      trafficSnapshots: uploadTotal ? [{ userUuid: 'queued-user', uploadTotal, downloadTotal: '0' }] : []
    });
    try {
      const writes = [report('1', '1', '100'), report('1', '4', '130'), report('1', '2', '110'), report('', ''), report('2', '1', '5')];
      release();
      await hold;
      await Promise.all(writes);
      await agent.flushTrafficHourlyMetrics();
      expect((await prisma.user.findUniqueOrThrow({ where: { id: 'queued-user' } })).trafficUsedBytes).toBe(135n);
      expect((await telemetryPrisma.trafficHourlyMetric.findFirstOrThrow({ where: { nodeId: 'queued' } })).upload).toBe(135n);
    } finally {
      release();
      await agent.onModuleDestroy();
    }
  });
});
