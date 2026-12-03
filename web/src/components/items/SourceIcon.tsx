import type { SourceInfo } from "@maudecode/cowtail-protocol";

import { Icon, type IconName } from "../ui";

// A source's uploaded icon, or a glyph while it has none. An incident shows its own glyph.
export default function SourceIcon({
  source,
  glyph = "box",
  large = false,
}: {
  source?: SourceInfo;
  glyph?: IconName;
  large?: boolean;
}) {
  const size = large ? "size-[30px] rounded-[9px]" : "size-[22px] rounded-md";
  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden bg-surface-2 text-txt ${size}`}
    >
      {source?.iconUrl ? (
        <img src={source.iconUrl} alt="" className="size-full object-cover" />
      ) : (
        <Icon name={glyph} />
      )}
    </span>
  );
}
