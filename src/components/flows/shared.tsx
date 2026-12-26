'use client';

/**
 * Flow shared types — HIDDEN: removed from active use.
 * Kept in place only so that no import paths break.
 */

export type NodeType = string;

export type BuilderNode = {
  id: string;
  type: NodeType;
  node_key: string;
  config: Record<string, unknown>;
  position_x: number;
  position_y: number;
  [key: string]: unknown;
};

export const NODE_META: Record<string, { label: string; [k: string]: unknown }> = {};

export const nodeColors: Record<string, string> = {};

export function slugify(input: string): string {
  return input
    .toString()
    .toLowerCase()
    .replace(/[^\w]+/g, '-')
    .replace(/^-+|-+$/g, '');
}