import { Shell } from "@/components/shell";
import { Editor } from "@/components/editor";
import { gate } from "@/lib/guard";
import { getTree, parentOptions } from "@/lib/pages";
import { levelOf } from "@/lib/access";
import { getLang, getT } from "@/lib/i18n-server";
import { localTree, localVersions } from "@/lib/system-pages";
import { newFolder } from "@/lib/media";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return { title: (await getT())("New page") };
}

export default async function NewPage({
  searchParams,
}: {
  searchParams: Promise<{ parent?: string; import?: string }>;
}) {
  const level = levelOf(await gate("edit"));
  const sp = await searchParams;
  const p = sp.parent;
  const lang = await getLang();
  const parents = parentOptions(localTree(await getTree(level), await localVersions(lang)));
  const parentId = p && /^\d{1,9}$/.test(p) && parents.some((x) => x.id === Number(p)) ? Number(p) : null;
  return (
    <Shell live={false} wide>
      <Editor
        mode="new"
        // the new page's picture folder: what's uploaded while writing goes in there
        folder={newFolder()}
        initial={{ title: "", content: "", parentId, rev: 0 }}
        parents={parents}
        importMode={sp.import === "1"}
        // written in the language the author reads the wiki in, unless they say otherwise
        pageLang={{ value: lang, taken: [] }}
      />
    </Shell>
  );
}
