import { redirect } from "next/navigation";

// The Jibble page became "Clock sources". This address only keeps old bookmarks and notices working; it is not a menu item.
export default async function OldJibblePage({ searchParams }: { searchParams: Promise<{ preview?: string }> }) {
  const params = await searchParams;
  redirect(params.preview ? `/clock-sources?tab=connection&preview=${encodeURIComponent(params.preview)}` : "/clock-sources");
}
