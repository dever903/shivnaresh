export interface GwrImageDataResult {
  imageData: ImageData;
  meta?: {
    applied?: boolean;
    skipReason?: string | null;
    [key: string]: unknown;
  };
}

export function removeWatermarkFromImageDataSync(
  imageData: ImageData,
  options?: Record<string, unknown>
): GwrImageDataResult;
