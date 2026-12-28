export type ReviewMask = {
  key: string;
  label: string;
  description: string;
  color: [number, number, number, number];
  visible: boolean;
  editable: boolean;
  data: string;
};

export type ReviewImage = {
  key: string;
  label: string;
  name: string;
  url: string;
};

export type ReviewFrame = {
  id: string;
  index: number;
  label: string;
  images: ReviewImage[];
};

export type ReviewUnit = {
  id: string;
  label: string;
  description: string;
  width: number;
  height: number;
  masks: ReviewMask[];
  frames: ReviewFrame[];
};

export type ReviewBootstrap = {
  sessionId: string;
  title: string;
  subtitle: string;
  units: ReviewUnit[];
};

export type ReviewViewing = {
  unitId: string;
  frameId: string;
  frameIndex: number;
  variants: string[];
};

export type ReviewMaskAttachment = {
  key: string;
  label: string;
  description: string;
  editable: boolean;
  color: [number, number, number, number];
  maskId: string;
  segmentId: string;
};

export type ReviewElectronBridge = {
  bootstrap(): Promise<ReviewBootstrap>;
  reportFrame(report: {
    unitId: string;
    frameId: string;
    variant: string;
    masksVisible: boolean;
    dwellMs: number;
  }): Promise<{
    accepted: true;
    alreadySeen: boolean;
    seenCount: number;
    totalFrames: number;
  }>;
  submitMask(mask: {
    unitId: string;
    maskKey: string;
    data: string;
  }): Promise<{ accepted: true }>;
  complete(payload: { sessionId: string }): Promise<{
    completed: true;
    frames: Array<{
      unitId: string;
      frameId: string;
      frameIndex: number;
      variant: string;
    }>;
  }>;
  close(): Promise<{ closed: boolean }>;
};
