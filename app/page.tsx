import DeckRecognizer from "./components/DeckRecognizer";
import changelogData from "@/public/changelog.json";

const initialChangelogUpdates = changelogData.updates.slice(0, 5);

export default function Home() {
  return (
    <main className="h-dvh w-screen overflow-hidden bg-black text-white">
      <DeckRecognizer initialChangelogUpdates={initialChangelogUpdates} />
    </main>
  );
}
