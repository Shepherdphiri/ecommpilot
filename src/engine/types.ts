export type ChannelId =
  | 'shopify'
  | 'takealot'
  | 'amazon_sp'
  | 'amazon_vendor'
  | 'makro'
  | 'leroy_merlin';

export type DataSourceOrigin = 'csv_upload' | 'json_upload' | 'api_connector';

export type CurrencyCode = 'ZAR' | 'USD' | 'EUR' | 'GBP';

export type ListingStatus = 'active' | 'non_buyable' | 'suppressed' | 'draft' | 'out_of_stock';

export type IssueCategory =
  | 'stockout'
  | 'dead_stock'
  | 'aged_storage'
  | 'buyability'
  | 'buy_box'
  | 'pricing'
  | 'listing_quality'
  | 'vendor_asn'
  | 'category_compliance'
  | 'returns'
  | 'review_health'
  | 'sla_breach'
  | 'inter_channel_transfer';

export type IssueSeverity = 'critical' | 'high' | 'medium';

export type TaskStatus =
  | 'Open'
  | 'In Progress'
  | 'Blocked'
  | 'Waiting'
  | 'Resolved'
  | 'Cancelled';

export type SmartOwnerRole =
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Ecommerce Manager'
  | 'Marketplace Manager'
  | 'Vendor Operations Manager'
  | 'Operations Director';

export type RoleActionPackId =
  | 'all'
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Marketplace Manager'
  | 'Executive';

export type ActionType =
  | 'replenish_stock'
  | 'transfer_stock'
  | 'liquidate_dead_stock'
  | 'restore_buyability'
  | 'reprice_buybox'
  | 'bundle_or_pause_ads'
  | 'fix_margin'
  | 'enrich_listing'
  | 'resolve_asn_po'
  | 'complete_attributes'
  | 'audit_returns'
  | 'resolve_sla';

export interface UnifiedSkuRecord {
  sku: string;
  title: string;
  category: string;
  collection: string;
  channel: ChannelId;
  sourceOrigin: DataSourceOrigin;

  stockOnHand: number;
  reservedStock: number;
  inboundStock: number;
  recommendedReorderQty: number;
  leadTimeDays: number;
  dailyVelocity: number;
  velocityChange14dPct: number;
  unitsSold30d: number;

  sellingPrice: number;
  unitCost: number;
  marketplaceFeePct: number;
  fulfillmentCost: number;
  shippingCost: number;
  vatRatePct: number;
  adCostPerUnit: number;
  minMarginPct: number;
  msrp: number;
  buyBoxPrice: number | null;
  buyBoxOwned: boolean;

  listingStatus: ListingStatus;
  imageCount: number;
  titleLength: number;
  hasBrandAttribute: boolean;
  hasBarcodeGtin: boolean;
  attributeCompletionPct: number;
  categoryCompliant: boolean;
  descriptionChars: number;
  reviewRating: number;
  returnRatePct: number;

  poFillRatePct: number;
  asnComplianceOk: boolean;
  chargebackRiskAmount: number;
  dispatchSlaBreachPct: number;
  syncLatencyMinutes: number;
  lastSyncedAt: string;

  // Slot presence flags prevent unuploaded zero/placeholder fields from triggering false diagnostics
  hasCatalogData?: boolean;
  hasInventoryData?: boolean;
  hasOrdersData?: boolean;
  hasPricingData?: boolean;
  hasComplianceData?: boolean;
  hasListingQualityData?: boolean;
  hasDispatchComplianceData?: boolean;
  hasVendorComplianceData?: boolean;
}

export interface UnitEconomicsBreakdown {
  evaluatedPrice: number;
  costPrice: number;
  marketplaceFeePct: number;
  commission: number;
  shippingCost: number;
  fulfillmentCost: number;
  vatRatePct: number;
  vatAmount: number;
  adCost: number;
  netUnitProfit: number;
  netMarginPct: number;
  breakEvenPrice: number;
  safeMinimumPrice: number;
  isLossMaking: boolean;
  belowMinMargin: boolean;
  hasValidCost?: boolean;
}

export interface DecisionTrustAudit {
  dataUsed: string;
  ruleTriggered: string;
  calculation: string;
  confidence: string;
  ifDoNothing: string;
  ifAct: string;
}

export interface PlaybookStep {
  stepNumber: number;
  instruction: string;
  completed: boolean;
}

export interface OperationalPlaybook {
  title: string;
  steps: PlaybookStep[];
  expectedOutcome: string;
  estimatedTimeLabel: string;
}

export interface ExecutionDecision {
  id: string;
  sku: string;
  productTitle: string;
  channel: ChannelId;
  category: IssueCategory;
  severity: IssueSeverity;
  priorityRank: number;
  priorityScore: number;

  // Problem -> Root Cause -> Decision -> Task -> Resolution -> Outcome
  issue: string;
  whyItHappened: string;
  whatMustBeDone: string;
  whoShouldDoIt: SmartOwnerRole;
  whenItShouldBeDone: string;
  expectedResult: string;

  // Standardized 14-Day Financial Exposure (Separated — never combined)
  estimatedRevenueAtRisk: number;
  estimatedNetMarginRisk14d: number;
  estimatedRecoverableRevenue: number;
  estimatedRecoverableMargin: number;
  workingCapitalTrapped: number;
  storageFeeExposure: number;
  returnCostExposure: number;
  confidenceScore: number; // 0-100
  learningNote?: string;

  // Commercial Safety & Trust Layer
  unitEconomics: UnitEconomicsBreakdown;
  trustAudit: DecisionTrustAudit;
  safetyBlockedPriceCut?: boolean;

  // Operational Playbook
  playbook: OperationalPlaybook;

  // Root Cause Specifics (Stock, Velocity, Lead Time, etc.)
  rootCauseMetrics: { label: string; value: string; tone?: 'critical' | 'warning' | 'neutral' }[];

  actionType: ActionType;
  suggestedTargetPrice?: number;
  suggestedReorderUnits?: number;
  transferQty?: number;
  transferFromChannel?: ChannelId;
  transferFromSku?: string;
  detectedAt: string;

  // Recommendation Validation & Continuous Improvement
  lifecycleStatus?: RecommendationLifecycleStatus;
  calibrationAdjustmentPct?: number;
}

export interface ExecutionTask {
  taskId: string;
  decisionId: string;
  sku: string;
  productTitle: string;
  issue: string;
  whyItHappened: string;
  platform: ChannelId;
  category: IssueCategory;
  actionType?: ActionType;
  priority: IssueSeverity;
  revenueImpact: number;
  netMarginRisk14d: number;
  recoverableRevenue: number;
  confidenceScore: number;
  assignedTo: SmartOwnerRole;
  dueDate: string; // YYYY-MM-DD
  status: TaskStatus;
  whatMustBeDone: string;
  expectedResult: string;
  playbook: OperationalPlaybook;
  notes: string;
  evidenceFileName?: string;
  evidenceSummary?: string;
  createdAt: string;
  resolvedAt?: string;
  resolutionTimeHours?: number;
  recoveredRevenueActual?: number;
}

export interface LearningRecord {
  id: string;
  taskId: string;
  issueType: string;
  category: IssueCategory;
  marketplace: ChannelId;
  sku: string;
  productTitle: string;
  rootCause: string;
  actionTaken: string;
  assignedTeam: SmartOwnerRole;
  timeToResolveHours: number;
  timeToResolveLabel: string;
  revenueAtRisk: number;
  recoveredRevenue: number;
  notes: string;
  evidenceFileName?: string;
  resolvedAt: string;
  status?: 'verified' | 'superseded';
  supersededAt?: string;
  supersededReason?: string;
}

export type RecommendationLifecycleStatus =
  | 'presented'
  | 'accepted'
  | 'rejected'
  | 'implemented'
  | 'verified';

export type RejectionReason =
  | 'inaccurate_data'
  | 'margin_too_thin'
  | 'supplier_constraint'
  | 'channel_policy_conflict'
  | 'already_handled'
  | 'not_priority';

export type IssueValidationStatus = 'verified_fixed' | 'pending_reupload' | 'partial_fix';

export interface RecommendationLifecycleRecord {
  decisionId: string;
  sku: string;
  productTitle: string;
  channel: ChannelId;
  category: IssueCategory;
  actionType: ActionType;
  issue: string;
  status: RecommendationLifecycleStatus;
  presentedAt: string;
  lastUpdatedAt: string;
  acceptedAt?: string;
  rejectedAt?: string;
  implementedAt?: string;
  verifiedAt?: string;
  rejectionReason?: RejectionReason;
  rejectionNote?: string;
  predictedMarginRisk14d: number;
  predictedRecoverableMargin: number;
  verifiedRevenueRecovered: number;
  issueValidationStatus?: IssueValidationStatus;
  issueValidationDetail?: string;
  validationNotes?: string;
}

export interface RejectionReasonBreakdownItem {
  reason: RejectionReason;
  label: string;
  count: number;
  sharePct: number;
}

export interface HistoricalCategoryPerformance {
  key: string;
  channel: ChannelId;
  category: IssueCategory;
  categoryLabel: string;
  presented: number;
  accepted: number;
  rejected: number;
  implemented: number;
  verified: number;
  acceptanceRatePct: number;
  verificationRatePct: number;
  predictedRecoveryTotal: number;
  verifiedRecoveryTotal: number;
  recoveryAccuracyPct: number;
  learnedPriorityMultiplier: number;
  adjustmentNote: string;
}

export interface IndustryBenchmarkMetric {
  id: string;
  metric: string;
  merchantValue: string;
  industryBenchmark: string;
  topQuartileTarget: string;
  deltaLabel: string;
  status: 'ahead' | 'on_track' | 'lagging';
  sourceNote: string;
}

export interface RecommendationAccuracySummary {
  totalPresented: number;
  acceptedCount: number;
  rejectedCount: number;
  implementedCount: number;
  verifiedCount: number;
  pendingDecisionCount: number;
  acceptanceRatePct: number;
  implementationRatePct: number;
  verificationRatePct: number;
  predictedRecoveryOnVerified: number;
  verifiedRevenueRecoveredTotal: number;
  revenueValidationAccuracyPct: number;
  issueResolutionVerifiedCount: number;
  issueResolutionValidationRatePct: number;
  rejectionReasons: RejectionReasonBreakdownItem[];
  categoryPerformance: HistoricalCategoryPerformance[];
  benchmarks: IndustryBenchmarkMetric[];
  continuousImprovementSummary: string;
}

export interface TaskOverride {
  status?: TaskStatus;
  assignedTo?: SmartOwnerRole;
  dueDate?: string;
  notes?: string;
  completedStepNumbers?: number[];
  evidenceFileName?: string;
  evidenceFile?: File;
  evidenceSummary?: string;
  resolvedAt?: string;
  recoveredRevenueActual?: number;
}

export interface MarketplaceCommandMeta {
  id: ChannelId;
  name: string;
  shortName: string;
  commandCenterTitle: string;
  specialistRole: string;
  focusAreas: string[];
  protocol: string;
  region: string;
  defaultFeePct: number;
}

export interface MarketplaceStats {
  channel: ChannelId;
  name: string;
  openIssues: number;
  criticalIssues: number;
  revenueAtRisk: number;
  recoverableRevenue: number;
  resolvedCount: number;
  recoveredRevenue: number;
  topFocus: string;
}

export interface TeamPerformanceStats {
  team: SmartOwnerRole;
  openTasks: number;
  resolvedTasks: number;
  avgResolutionHours: number;
  recoveredRevenue: number;
}

export interface CeoSummaryMetrics {
  revenueProtected: number;
  revenueRecoveredThisMonth: number;
  mostProblematicMarketplace: string;
  fastestResolvingTeam: string;
  mostFrequentWeakness: string;
}

export interface MonthlyImpactMetrics {
  issuesDetected: number;
  issuesResolved: number;
  resolutionRatePct: number;
  avgResolutionTimeHours: number;
  revenueAtRisk: number;
  revenueRecovered: number;
  topOperationalRisks: { label: string; count: number; revenueAtRisk: number }[];
  topTeamPerformance: TeamPerformanceStats[];
}

export type MarketplaceFeedSlotId =
  | 'shopify_products'
  | 'shopify_inventory'
  | 'shopify_orders'
  | 'takealot_offers'
  | 'takealot_sales'
  | 'takealot_inventory'
  | 'amazon_listings'
  | 'amazon_orders'
  | 'amazon_fba_inventory'
  | 'amazon_pricing'
  | 'makro_products'
  | 'makro_inventory'
  | 'makro_orders'
  | 'leroy_products'
  | 'leroy_inventory'
  | 'leroy_orders'
  | 'amazon_vendor_edi';

export interface FeedSlotPersistence {
  slotId: MarketplaceFeedSlotId;
  channel: ChannelId;
  status: 'uploaded' | 'missing';
  lastUploadedAt: string | null;
  recordsImported: number;
  fileName?: string;
}

export interface MarketplaceFeedSlotDefinition {
  slotId: MarketplaceFeedSlotId;
  channel: ChannelId;
  title: string;
  description: string;
  required: boolean;
  expectedColumns: string[];
  weightPct: number;
  unlocksSummary: string;
}

export interface MarketplaceFeedSlotStatus extends MarketplaceFeedSlotDefinition {
  status: 'uploaded' | 'missing';
  lastUploadedAt: string | null;
  recordsImported: number;
  fileName?: string;
  /** Readiness score contributed by this section (0 when missing, 100 when uploaded) */
  sectionReadinessScore: number;
  /** Required companion files missing for full cross-file analysis */
  missingRequiredFiles: string[];
}

export interface AnalysisCapabilityStatus {
  id: string;
  channel: ChannelId;
  title: string;
  description: string;
  requiredSlotIds: MarketplaceFeedSlotId[];
  requiredFileLabels: string[];
  missingFileLabels: string[];
  status: 'available' | 'blocked';
  blockedReason?: string;
}

export interface MarketplaceDataCenterStatus {
  channel: ChannelId;
  name: string;
  readinessScore: number;
  uploadedCount: number;
  totalSlotsCount: number;
  missingRequiredFiles: string[];
  slots: MarketplaceFeedSlotStatus[];
  analyses: AnalysisCapabilityStatus[];
  availableAnalysesCount: number;
  blockedAnalysesCount: number;
}

export interface UploadRowIssue {
  rowNumber: number;
  field: string;
  reason: string;
}

export interface UploadProcessingSummary {
  processedRows: number;
  successfulRows: number;
  skippedRows: number;
  rowIssues: UploadRowIssue[];
  fieldMappingConfidence: number;
  mappedFields: string[];
}

export interface RevenueHistoryPoint {
  saleDate: string;
  grossRevenue: number;
  unitsSold: number;
  skuCount: number;
}

export interface WarRoomSnapshot {
  generatedAt: string;
  merchantName: string;
  currency: CurrencyCode;
  sourceLabel: string;
  todayDate: string;

  // War Room Primary KPIs (Separated & Deduplicated — never combined)
  revenueAtRisk: number;
  netMarginRisk14d: number;
  revenueRecoverable: number;
  workingCapitalTrapped: number;
  storageFeeExposure: number;
  returnCostExposure: number;
  criticalIssuesCount: number;
  highIssuesCount: number;
  tasksDueTodayCount: number;
  overdueTasksCount: number;
  completedTasksCount: number;
  revenueRecoveredThisMonth: number;
  operationalPerformanceScore: number;

  mostImportantAction: {
    headline: string;
    detail: string;
    expectedRecovery: number;
    channel: ChannelId;
    taskId?: string;
  } | null;

  decisions: ExecutionDecision[];
  rejectedDecisions: ExecutionDecision[];
  tasks: ExecutionTask[];
  learningHistory: LearningRecord[];
  recommendationLedger: RecommendationLifecycleRecord[];
  recommendationAccuracy: RecommendationAccuracySummary;
  marketplaceStats: MarketplaceStats[];
  dataCenters: MarketplaceDataCenterStatus[];
  ceoSummary: CeoSummaryMetrics;
  monthlyImpact: MonthlyImpactMetrics;
  records: UnifiedSkuRecord[];
  pagination?: {
    page: number;
    pageSize: number;
    totalDecisions: number;
    totalTasks: number;
  };
}

export interface OperationsDirectorAnswer {
  question: string;
  headlineDecision: string;
  directAnswer: string;
  actionPlan: {
    step: number;
    marketplace: string;
    action: string;
    owner: string;
    expectedRecovery: string;
  }[];
  generatedAt: string;
  sourceMode?: 'ai' | 'deterministic';
  degradedMode?: boolean;
  degradedReason?: string;
}

export type TeamRole =
  | 'Owner'
  | 'Admin'
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Marketplace Manager'
  | 'Executive';

export type TeamMemberStatus = 'active' | 'invited' | 'suspended';

export interface WorkspaceSummary {
  id: string;
  name: string;
  currency: CurrencyCode;
  createdAt: string;
  ownerName: string;
  ownerEmail: string;
  role: TeamRole;
  hasUploads?: boolean;
}

export interface TeamMemberRecord {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: TeamRole;
  status: TeamMemberStatus;
  lastActiveAt: string;
  createdAt: string;
}

export interface PendingInviteRecord {
  id: string;
  email: string;
  role: TeamRole;
  status: 'pending' | 'accepted' | 'cancelled' | 'expired';
  invitedByEmail?: string;
  invitedAt: string;
}

export interface PendingUserInvite {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceCurrency: CurrencyCode;
  email: string;
  role: TeamRole;
  invitedByEmail: string;
  createdAt: string;
  expiresAt?: string | null;
}

export type WorkspaceAuditAction =
  | 'user_invited'
  | 'invite_resent'
  | 'invite_cancelled'
  | 'invite_accepted'
  | 'invite_declined'
  | 'role_changed'
  | 'access_suspended'
  | 'access_reactivated'
  | 'access_removed'
  | 'workspace_created'
  | 'workspace_updated'
  | 'ownership_transferred'
  | 'slot_cleared'
  | 'upload_processed';

export interface WorkspaceAuditRecord {
  id: string;
  actorEmail: string;
  actionType: WorkspaceAuditAction;
  targetEmail?: string;
  details: string;
  createdAt: string;
}

export interface NotificationPreferences {
  dailyBrief: boolean;
  criticalAlerts: boolean;
  stockoutAlerts: boolean;
  weeklyDigest: boolean;
  briefTime: string;
}

export interface OnboardingState {
  workspaceCreated: boolean;
  selectedMarketplace: ChannelId | null;
  firstExportUploaded: boolean;
  analysisGenerated: boolean;
  tasksReviewed: boolean;
  checklistDismissed: boolean;
  showMarketplaceSetupModal: boolean;
}

export interface SaaSWorkspaceState {
  workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  currentUser: {
    id: string;
    name: string;
    email: string;
    role: TeamRole;
    notificationPreferences: NotificationPreferences;
  };
  teamMembers: TeamMemberRecord[];
  pendingInvites: PendingInviteRecord[];
  auditLogs: WorkspaceAuditRecord[];
  totalAuditLogs?: number;
  onboarding: OnboardingState;
}

