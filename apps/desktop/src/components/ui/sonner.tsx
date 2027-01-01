import { Toaster as Sonner, type ToasterProps } from 'sonner';

export function Toaster({ theme = 'system', ...props }: ToasterProps) {
  return (
    <Sonner
      theme={theme}
      position="bottom-right"
      richColors
      closeButton
      toastOptions={{
        classNames: {
          toast:
            'group border border-border bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md text-xs',
          description: 'text-muted-foreground text-xs',
        },
      }}
      {...props}
    />
  );
}
