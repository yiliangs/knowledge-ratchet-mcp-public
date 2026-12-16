import { Catalog } from "./catalog.js";
import type { CatalogConfig } from "./config.js";
import { defaultConfig } from "./config.js";
import { ManagedRatchetStore } from "./store.js";

export const SERVER_NAME = "knowledge-ratchet";
export const SERVER_TITLE = "Knowledge Ratchet";
export const SERVER_VERSION = "0.3.0";

export interface RuntimeStatus {
  state: "ready";
  server: {
    name: string;
    title: string;
    version: string;
    transport: "stdio";
    startedAt: string;
    uptimeSeconds: number;
  };
  catalog: Catalog["stats"] & {
    revision: string;
    latestActivityAt: string | null;
  };
  drafts: {
    total: number;
    byStatus: Record<"pending" | "approved" | "dismissed", number>;
  };
  store: {
    path: string;
    autoPublish: boolean;
    publicationMode: "review" | "automatic";
    publishBranch: string;
  };
}

export class KnowledgeRatchetRuntime {
  readonly store: ManagedRatchetStore;
  private readonly startedAt = new Date();
  private catalogRevision: string | undefined;
  private catalogPromise: Promise<Catalog>;

  constructor(readonly config: CatalogConfig = defaultConfig()) {
    this.store = new ManagedRatchetStore(config);
    this.catalogPromise = this.buildCatalog();
  }

  async getCatalog(force = false): Promise<Catalog> {
    const revision = await this.store.revision();
    if (force || (this.catalogRevision !== undefined && revision !== this.catalogRevision)) {
      this.catalogPromise = this.buildCatalog();
    }
    return this.catalogPromise;
  }

  async status(force = false): Promise<RuntimeStatus> {
    const [catalog, drafts, revision] = await Promise.all([
      this.getCatalog(force),
      this.store.drafts(),
      this.store.revision(),
    ]);
    const latestActivityAt = catalog.ratchets.reduce<string | null>((latest, ratchet) => {
      const candidate = ratchet.updatedAt;
      return latest === null || candidate > latest ? candidate : latest;
    }, null);

    return {
      state: "ready",
      server: {
        name: SERVER_NAME,
        title: SERVER_TITLE,
        version: SERVER_VERSION,
        transport: "stdio",
        startedAt: this.startedAt.toISOString(),
        uptimeSeconds: Math.floor((Date.now() - this.startedAt.getTime()) / 1000),
      },
      catalog: {
        ...catalog.stats,
        revision,
        latestActivityAt,
      },
      drafts: {
        total: drafts.length,
        byStatus: {
          pending: drafts.filter((draft) => draft.status === "pending").length,
          approved: drafts.filter((draft) => draft.status === "approved").length,
          dismissed: drafts.filter((draft) => draft.status === "dismissed").length,
        },
      },
      store: {
        path: this.config.storeRoot,
        autoPublish: this.config.autoPublish,
        publicationMode: this.config.publicationMode,
        publishBranch: this.config.publishBranch,
      },
    };
  }

  private async buildCatalog(): Promise<Catalog> {
    const [catalog, revision] = await Promise.all([
      Catalog.build(this.config),
      this.store.revision(),
    ]);
    this.catalogRevision = revision;
    return catalog;
  }
}
