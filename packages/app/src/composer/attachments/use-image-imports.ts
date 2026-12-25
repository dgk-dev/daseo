import { useCallback, useRef, useState } from "react";
import type { ImageAttachment } from "@/composer/types";

interface ImageImports {
  /** True while any batch is still being imported; Send waits for it. */
  isImporting: boolean;
  /**
   * Adds a batch of images once it is imported and every batch before it has been added or has
   * failed, so images land in the order they were given, not in the order they finish. Rejects
   * when the batch does.
   */
  importImages: (batch: Promise<ImageAttachment[]>) => Promise<ImageAttachment[]>;
}

/** Daseo delta 181: the one way pasted, dropped, and picked images enter the composer's list. */
export function useImageImports(addImages: (images: ImageAttachment[]) => void): ImageImports {
  const [pendingBatches, setPendingBatches] = useState(0);
  const lastBatchRef = useRef<Promise<void>>(Promise.resolve());

  const importImages = useCallback(
    (batch: Promise<ImageAttachment[]>) => {
      setPendingBatches((pending) => pending + 1);
      const before = lastBatchRef.current;
      const addInTurn = async () => {
        try {
          const [imported] = await Promise.allSettled([batch, before]);
          if (imported.status === "rejected") throw imported.reason;
          if (imported.value.length > 0) addImages(imported.value);
          return imported.value;
        } finally {
          setPendingBatches((pending) => pending - 1);
        }
      };
      const added = addInTurn();
      lastBatchRef.current = added.then(
        () => undefined,
        () => undefined,
      );
      return added;
    },
    [addImages],
  );

  return { isImporting: pendingBatches > 0, importImages };
}
