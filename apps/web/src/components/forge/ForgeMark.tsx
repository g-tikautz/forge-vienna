import { cn } from "~/lib/utils";
import forgeMarkUrl from "./forge-mark.svg";

export function ForgeMark(props: { readonly className?: string | undefined }) {
  return <img src={forgeMarkUrl} alt="" className={props.className} />;
}

export function ForgeWordmark(props: { readonly className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-semibold tracking-tight",
        props.className,
      )}
    >
      <ForgeMark className="size-[1.25em] shrink-0" />
      {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product wordmark */}
      <span>Forge</span>
    </span>
  );
}
