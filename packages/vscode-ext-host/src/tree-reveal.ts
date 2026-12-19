export interface TreeRevealOptions {
  readonly select?: boolean;
  readonly focus?: boolean;
  readonly expand?: boolean | number;
}

export interface TreeRevealRequest {
  readonly requestId: string;
  readonly length: number;
  readonly revision: number;
  readonly select: boolean;
  readonly focus: boolean;
  readonly expand: number;
}
