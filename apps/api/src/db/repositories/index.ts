import type { Database } from "better-sqlite3";
import type { SecretVault } from "../../lib/secretVault.js";
import { AIUsageRepository } from "./aiUsage.js";
import { ClipRepository } from "./clips.js";
import { PlatformConnectionRepository } from "./connections.js";
import { HealthSnapshotRepository } from "./healthSnapshots.js";
import { HypeWindowRepository } from "./hype.js";
import { JobRepository } from "./jobs.js";
import { LongformProjectRepository } from "./longform.js";
import { PublishJobRepository } from "./publish.js";
import { SettingsRepository } from "./settings.js";
import { SceneTemplateRepository } from "./templates.js";
import { TimelineRepository } from "./timelines.js";
import { TranscriptRepository } from "./transcripts.js";
import { VodRepository } from "./vods.js";

export interface Repositories {
  readonly settings: SettingsRepository;
  readonly vods: VodRepository;
  readonly hype: HypeWindowRepository;
  readonly clips: ClipRepository;
  readonly templates: SceneTemplateRepository;
  readonly publish: PublishJobRepository;
  readonly jobs: JobRepository;
  readonly aiUsage: AIUsageRepository;
  readonly healthSnapshots: HealthSnapshotRepository;
  readonly transcripts: TranscriptRepository;
  readonly timelines: TimelineRepository;
  readonly longform: LongformProjectRepository;
  readonly connections?: PlatformConnectionRepository;
}

export function createRepositories(db: Database, vault?: SecretVault): Repositories {
  return {
    settings: new SettingsRepository(db),
    vods: new VodRepository(db),
    hype: new HypeWindowRepository(db),
    clips: new ClipRepository(db),
    templates: new SceneTemplateRepository(db),
    publish: new PublishJobRepository(db),
    jobs: new JobRepository(db),
    aiUsage: new AIUsageRepository(db),
    healthSnapshots: new HealthSnapshotRepository(db),
    transcripts: new TranscriptRepository(db),
    timelines: new TimelineRepository(db),
    longform: new LongformProjectRepository(db),
    ...(vault ? { connections: new PlatformConnectionRepository(db, vault) } : {}),
  };
}

export {
  SettingsRepository,
  VodRepository,
  HypeWindowRepository,
  ClipRepository,
  SceneTemplateRepository,
  PublishJobRepository,
  JobRepository,
  AIUsageRepository,
  HealthSnapshotRepository,
  TranscriptRepository,
  TimelineRepository,
  LongformProjectRepository,
  PlatformConnectionRepository,
};
