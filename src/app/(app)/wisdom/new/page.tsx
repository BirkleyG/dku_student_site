import { redirect } from "next/navigation";

/** "Start a topic" is now "Add a place" on the map. */
export default function NewWisdomPage() {
  redirect("/wisdom?add=1");
}
