import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { Editor } from "@/components/editor";
import { gate } from "@/lib/guard";
import { getTree, getVisiblePage, parentOptions } from "@/lib/pages";
import { levelOf } from "@/lib/access";
import { SLUG_RE } from "@/lib/validate";
import { getLang, getT } from "@/lib/i18n-server";
import { localPage, localTree, localVersions } from "@/lib/system-pages";
import { getSettings } from "@/lib/settings";
import { originalLang, versionLangs, UI_LANGS } from "@/lib/translation";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return { title: (await getT())("Edit page") };
}

export default async function EditPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const level = levelOf(await gate("edit"));
  if (!SLUG_RE.test(slug) || slug.length > 80) notFound();
  const stored = await getVisiblePage(slug, level);
  if (!stored) notFound();
  // an unedited built-in page opens in the editor's language, as it was shown
  const lang = await getLang();
  const local = await localVersions(lang);
  const page = localPage(stored, local);
  const builtin = local.get(stored.slug)?.kind === "builtin";
  // the original's language; versions only for pages that aren't shown in every language anyway
  const original = builtin ? lang : originalLang(stored, await getSettings());
  const versions = builtin ? [] : await versionLangs(stored);
  const tabs = builtin
    ? undefined
    : [original, ...UI_LANGS.filter((l) => l !== original)].map((l) => ({
        lang: l,
        original: l === original,
        exists: l === original || versions.includes(l),
        current: l === original,
        href: l === original ? `/w/${page.slug}/edit` : `/w/${page.slug}/edit/${l}`,
      }));
  return (
    <Shell active={page.slug} rev={page.rev} editing wide>
      <Editor
        key={page.rev}
        mode="edit"
        slug={page.slug}
        folder={page.folder}
        initial={{ title: page.title, content: page.content, parentId: page.parent_id, rev: page.rev }}
        parents={parentOptions(localTree(await getTree(level), local), page.id)}
        pageLang={{ value: original, taken: versions }}
        tabs={tabs}
      />
    </Shell>
  );
}
