import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { Editor } from "@/components/editor";
import { gate } from "@/lib/guard";
import { getVisiblePage } from "@/lib/pages";
import { levelOf } from "@/lib/access";
import { SLUG_RE } from "@/lib/validate";
import { getT } from "@/lib/i18n-server";
import { getSettings } from "@/lib/settings";
import { localVersions } from "@/lib/system-pages";
import { deeplAvailable, getVersion, isUiLang, originalLang, UI_LANGS, versionLangs } from "@/lib/translation";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return { title: (await getT())("Edit page") };
}

/** Writes (or edits) the page's version in one language of the wiki. */
export default async function EditVersion({ params }: { params: Promise<{ slug: string; lang: string }> }) {
  const { slug, lang } = await params;
  const user = (await gate("edit"))!;
  if (!SLUG_RE.test(slug) || slug.length > 80 || !isUiLang(lang)) notFound();
  const page = await getVisiblePage(slug, levelOf(user));
  if (!page) notFound();
  // an unedited built-in page comes in both languages already
  if ((await localVersions(lang)).get(page.slug)?.kind === "builtin") notFound();
  const original = originalLang(page, await getSettings());
  if (lang === original) notFound();
  const v = await getVersion(page, lang);
  const versions = await versionLangs(page);
  const tabs = [original, ...UI_LANGS.filter((l) => l !== original)].map((l) => ({
    lang: l,
    original: l === original,
    exists: l === original || versions.includes(l),
    current: l === lang,
    href: l === original ? `/w/${page.slug}/edit` : `/w/${page.slug}/edit/${l}`,
  }));
  return (
    <Shell active={page.slug} rev={page.rev} editing wide>
      <Editor
        key={`${lang}:${v?.rev ?? 0}`}
        mode="edit"
        slug={page.slug}
        folder={page.folder}
        // a new version starts empty: written from scratch, from a copy, or from DeepL's draft
        initial={{ title: v?.title ?? "", content: v?.content ?? "", parentId: null, rev: v?.rev ?? 0 }}
        parents={[]}
        tabs={tabs}
        version={{
          lang,
          original,
          exists: !!v,
          deepl: await deeplAvailable(page.id),
          canDelete: !!v && (user.role === "admin" || v.createdBy === user.id),
          outdated: v?.outdated ? { from: v.sourceRev, to: page.rev } : null,
          source: { title: page.title, content: page.content },
        }}
      />
    </Shell>
  );
}
