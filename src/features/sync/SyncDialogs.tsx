import { useSync } from "@/stores/sync";
import { AddDeviceDialog } from "./AddDeviceDialog";
import { FirstMergeDialog, MergeCompletedDialog } from "./FirstMergeDialog";
import { RemovalsDialog } from "./RemovalsDialog";

export function SyncDialogs() {
  const adding = useSync((s) => s.addingDevice);
  const stopAdding = useSync((s) => s.stopAddingDevice);
  return (
    <>
      <AddDeviceDialog open={adding} onOpenChange={(open) => !open && void stopAdding()} />
      <FirstMergeDialog />
      <MergeCompletedDialog />
      <RemovalsDialog />
    </>
  );
}
