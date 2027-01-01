// Adapted from shadcn/ui (New York, Radix). See SHADCN-LICENSE.md.
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

function DialogContent({ children, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal">
      <DialogPrimitive.Overlay data-slot="dialog-overlay" className="overlay" />
      <DialogPrimitive.Content data-slot="dialog-content" className="modal stack" {...props}>
        {children}
        <DialogPrimitive.Close
          data-slot="dialog-close"
          className="btn icon ghost absolute right-4 top-4"
        >
          <XIcon />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function Dialog({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Root
      data-slot="dialog"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent {...(!description ? { "aria-describedby": undefined } : {})}>
        <DialogPrimitive.Title data-slot="dialog-title" className="pr-9">
          {title}
        </DialogPrimitive.Title>
        {description && (
          <DialogPrimitive.Description data-slot="dialog-description" className="muted">
            {description}
          </DialogPrimitive.Description>
        )}
        {children}
      </DialogContent>
    </DialogPrimitive.Root>
  );
}
