// KARD-1 eval fixtures — the 10 sample instructions the gate is scored on.
//
// Each row pairs a user-phrased instruction with the canonical
// `object_description` an upstream ORC pass would produce and the expected
// `edit_class` from §E.3.1. Source of truth for:
//   - lib/kard/intent-structurer.test.ts (wiring test)
//   - evals/kard-intent-structurer.ts    (real-LLM eval harness, if added)

import type { EditClass } from "./intent-structurer";

export type IntentFixture = {
  id: string;
  instruction: string;
  object_description: string;
  reference_image_url?: string;
  expected_edit_class: EditClass;
  /** Optional second-best class to accept. Lets evaluators grade semi-ambiguous rows. */
  acceptable_edit_classes?: EditClass[];
};

export const INTENT_STRUCTURER_FIXTURES: readonly IntentFixture[] = [
  {
    id: "recolor-jacket",
    instruction: "make her jacket green",
    object_description: "the red jacket on the woman",
    expected_edit_class: "color",
  },
  {
    id: "recolor-car",
    instruction: "recolor the car to candy-apple red",
    object_description: "the parked car in the foreground",
    expected_edit_class: "color",
  },
  {
    id: "material-sofa",
    instruction: "turn the sofa into leather",
    object_description: "the grey fabric sofa",
    expected_edit_class: "material",
  },
  {
    id: "material-wall",
    instruction: "make the wall look like brick",
    object_description: "the painted back wall",
    expected_edit_class: "material",
  },
  {
    id: "swap-dog",
    instruction: "swap the dog for a wolf",
    object_description: "the golden retriever sitting on the porch",
    expected_edit_class: "identity_swap",
  },
  {
    id: "swap-jacket-ref",
    instruction: "replace her jacket with this leather one",
    object_description: "the red jacket on the woman",
    reference_image_url: "https://example.com/ref/leather.jpg",
    expected_edit_class: "identity_swap",
    acceptable_edit_classes: ["material"],
  },
  {
    id: "remove-cup",
    instruction: "remove the coffee cup from the table",
    object_description: "the white coffee cup on the desk",
    expected_edit_class: "removal",
  },
  {
    id: "remove-sign",
    instruction: "delete the exit sign on the back wall",
    object_description: "the green exit sign above the door",
    expected_edit_class: "removal",
  },
  {
    id: "insert-trex",
    instruction: "insert a t-rex behind the tree",
    object_description: "the empty space behind the tree",
    expected_edit_class: "insertion",
  },
  {
    id: "bg-beach",
    instruction: "replace the background with a beach at sunset",
    object_description: "everything except the subject",
    expected_edit_class: "bg_replace",
  },
];
