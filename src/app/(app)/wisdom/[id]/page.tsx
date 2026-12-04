import { redirect } from "next/navigation";

/** Old topic-board links (/wisdom/<topicId>) land on the map. */
export default function OldWisdomTopicPage() {
  redirect("/wisdom");
}
