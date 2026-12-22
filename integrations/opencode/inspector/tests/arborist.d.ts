declare module "@npmcli/arborist" {
  export type ArboristNode = {
    location: string;
    package?: {
      version?: string;
    };
  };

  export type ArboristTree = {
    inventory: Map<string, ArboristNode>;
  };

  export class Arborist {
    constructor(options: Record<string, unknown>);
    reify(options: Record<string, unknown>): Promise<ArboristTree>;
  }
}
