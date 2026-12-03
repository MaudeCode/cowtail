import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";

import ItemDetailContent from "../components/items/ItemDetailContent";
import { QuickMute } from "../components/items/SenderControls";
import SenderTitle from "../components/items/SenderTitle";
import { QueryError } from "../components/ui";
import { itemQuery } from "../lib/queries";

// Answer first: sender, time, title and body, where the item stands, then the rest.
export default function ItemDetail() {
  const { id = "" } = useParams();
  const { data, error } = useQuery(itemQuery(id));
  if (error) return <QueryError error={error} />;
  if (!data) return null;
  const { item } = data;

  return (
    <article className="mx-auto max-w-3xl pt-1 pb-10">
      <SenderTitle
        source={item.sourceInfo}
        at={item.createdAt}
        title={item.title}
        accessory={<QuickMute key={item.sourceInfo.slug} slug={item.sourceInfo.slug} />}
      >
        {item.subtitle && (
          <p className="mt-1 font-mono text-xs text-gray-600 [overflow-wrap:anywhere]">
            {item.subtitle}
          </p>
        )}
      </SenderTitle>
      <ItemDetailContent detail={data} />
    </article>
  );
}
