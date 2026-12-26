import { ITEM_KINDS, KIND_LABELS, RELATIONS, RELATION_LABELS } from "@/domain/family-held";

export const RELATION_OPTIONS = RELATIONS.map((value) => ({ value, label: RELATION_LABELS[value] }));
export const KIND_OPTIONS = ITEM_KINDS.map((value) => ({ value, label: KIND_LABELS[value] }));
