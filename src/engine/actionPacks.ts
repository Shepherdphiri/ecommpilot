import {
  ExecutionDecision,
  IssueCategory,
  RoleActionPackId,
} from './types.ts';

export const ROLE_ACTION_PACKS: { id: RoleActionPackId; label: string; summary: string }[] = [
  {
    id: 'all',
    label: 'All Operations',
    summary: 'Full cross-functional War Room brief across all roles.',
  },
  {
    id: 'Inventory Manager',
    label: 'Inventory Manager Pack',
    summary: 'Only inventory tasks: stockouts, inter-channel transfers, and aged storage.',
  },
  {
    id: 'Content Manager',
    label: 'Content Manager Pack',
    summary: 'Only content tasks: listings, category compliance, returns, and review health.',
  },
  {
    id: 'Marketplace Manager',
    label: 'Marketplace Manager Pack',
    summary: 'Only marketplace tasks: buyability, Buy Box/margin safety, SLA breaches, and ASN.',
  },
  {
    id: 'Executive',
    label: 'Executive Financial Pack',
    summary: 'Only separated financial outcomes: margin risk, recoverable margin, trapped capital, storage & return exposures.',
  },
];

const INVENTORY_CATEGORIES: IssueCategory[] = [
  'stockout',
  'dead_stock',
  'aged_storage',
  'inter_channel_transfer',
];

const CONTENT_CATEGORIES: IssueCategory[] = [
  'listing_quality',
  'category_compliance',
  'returns',
  'review_health',
];

const MARKETPLACE_CATEGORIES: IssueCategory[] = [
  'buyability',
  'buy_box',
  'pricing',
  'sla_breach',
  'vendor_asn',
];

export function filterDecisionsForRolePack(
  decisions: ExecutionDecision[],
  pack: RoleActionPackId,
): ExecutionDecision[] {
  switch (pack) {
    case 'Inventory Manager':
      return decisions.filter((d) => INVENTORY_CATEGORIES.includes(d.category));
    case 'Content Manager':
      return decisions.filter((d) => CONTENT_CATEGORIES.includes(d.category));
    case 'Marketplace Manager':
      return decisions.filter((d) => MARKETPLACE_CATEGORIES.includes(d.category));
    case 'Executive':
      return [];
    case 'all':
    default:
      return decisions;
  }
}
