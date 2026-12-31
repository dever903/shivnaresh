import { useEffect, useRef, useState } from 'react';
import {
  api,
  compressImageForUpload,
  getProxiedImageUrl,
  getThumbnailUrl,
  resolveImageUrl,
  fileToDataUrl,
  prepareAndStandardizeImage,
  getToken,
  setToken,
  type AdminAccess,
  type AdminDelivery,
  type AdminSettings,
  type AdminStorageStats,
  type AdminUser,
  type AdminGeneration,
  type BinUploadItem,
  type CustomRequest,
  type FeatureControls,
  type HostStatus,
  type ModelCategory,
  type StorageUploadItem,
  type SystemLog,
  type User,
  type CursorSettings,
  type FashnCredits,
  type GatewayOrder,
  type UploadSet,
  downloadDirectFile,
} from '../lib/api';
import { useTheme, ThemeToggle } from '../lib/theme';
import { AdminLiveHelpTab } from '../components/AdminLiveHelpTab';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  Edit2,
  ExternalLink,
  FileArchive,
  FileText,
  Film,
  Folder,
  HardDrive,
  Inbox,
  Layers,
  Lock,
  MessageSquare,
  Move,
  Package,
  Paperclip,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  UploadCloud,
  Users,
  User as UserIcon,
  X,
} from 'lucide-react';

function playAdminNotificationChime() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15);
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch { }
}

function sendAdminNotification(title: string, body: string) {
  playAdminNotificationChime();
  if (!('Notification'in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body, icon: '/brand-mark-white.png' });
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission().then((perm) => {
      if (perm === 'granted') {
        new Notification(title, { body, icon: '/brand-mark-white.png' });
      }
    });
  }
}

const DEFAULT_FEATURE_CONTROLS: FeatureControls = {
  mySetTabs: {
    generated: true,
    edited: true,
    ready: true,
    sets: true,
    tempUploads: true,
    bin: true,
  },
  features: {
    video: true,
    customRequests: true,
    hdLogo: true,
    eraser: true,
    aiDesc: true,
    crop: true,
    dropLink: true,
    colorSwap: true,
    angleMemory: true,
    liveHelp: true,
  },
};

export default function Admin() {
  const { theme, toggleTheme } = useTheme();

  const [access, setAccess] = useState<AdminAccess | null>(null);
  const [me, setMe] = useState<User | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [categories, setCategories] = useState<ModelCategory[]>(() => {
    try {
      const cached = localStorage.getItem('cached_studio_models');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { }
    return [];
  });

  const updateCategoriesAndCache = (cats: ModelCategory[]) => {
    setCategories(cats);
    try {
      localStorage.setItem('cached_studio_models', JSON.stringify(cats));
    } catch { }
  };

  /* Tab Navigation */
  const [activeTab, setActiveTab] = useState<
    'overview' | 'requests' | 'user-sets' | 'photoshoots' | 'users' | 'generations' | 'gateway' | 'storage' | 'features' | 'cursor' | 'live-help' | 'settings' | 'models' | 'problems'
  >('overview');

  /* Photoshoot Quota Offer & Query State */
  const [photoshootFilter, setPhotoshootFilter] = useState<'all' | 'queries' | 'pending' | 'agreed'>('all');
  const [quotaEditUserId, setQuotaEditUserId] = useState<string | null>(null);
  const [quotaEditValue, setQuotaEditValue] = useState<number>(20);
  const [quotaEditNote, setQuotaEditNote] = useState<string>('');
  const [quotaUpdating, setQuotaUpdating] = useState(false);
  const [photoshootDrafts, setPhotoshootDrafts] = useState<Record<string, { done: number; quota: number }>>({});
  const [videoDrafts, setVideoDrafts] = useState<Record<string, { done: number; quota: number }>>({});
  const [quotaEmailDrafts, setQuotaEmailDrafts] = useState<Record<string, { notifyEmail: string; sendEmail: boolean; subject: string; body: string; expanded?: boolean }>>({});
  const [savingPhotoshootUserId, setSavingPhotoshootUserId] = useState<string | null>(null);
  const [savedPhotoshootUserId, setSavedPhotoshootUserId] = useState<string | null>(null);
  const [categorySeasonMap, setCategorySeasonMap] = useState<Record<string, string>>({});
  const [savingCategorySeason, setSavingCategorySeason] = useState<string | null>(null);
  const [globalAllowedTabs, setGlobalAllowedTabs] = useState<string[]>([
    'studio', 'color-swap', 'my-sets', 'description',
  ]);
  const [savingGlobalTabs, setSavingGlobalTabs] = useState(false);
  const [featureControls, setFeatureControls] = useState<FeatureControls>(DEFAULT_FEATURE_CONTROLS);
  const [selectedFeatureTarget, setSelectedFeatureTarget] = useState<string>('global');
  const [savingFeatureControls, setSavingFeatureControls] = useState(false);
  const [featureControlsStatus, setFeatureControlsStatus] = useState<{ ok: boolean; text: string } | null>(null);

  /* Cursor Settings Tab State */
  const [cursorDraft, setCursorDraft] = useState<CursorSettings>({ cursorSize: 96, followSpeed: 0.18, enabled: true });
  const [cursorSaving, setCursorSaving] = useState(false);
  const [cursorStatus, setCursorStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [cursorPreviewPos, setCursorPreviewPos] = useState<{ x: number; y: number; tilt: number }>({ x: 140, y: 90, tilt: 0 });
  const [cursorPreviewClick, setCursorPreviewClick] = useState(false);
  const cursorPreviewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (activeTab === 'cursor' || activeTab === 'settings') {
      api.getCursorSettings().then((cs) => {
        if (cs && typeof cs === 'object') setCursorDraft(cs);
      }).catch(() => { });
    }
  }, [activeTab]);

  /* Storage Tab State */
  const [storageStats, setStorageStats] = useState<AdminStorageStats | null>(null);
  const [storageStatsLoading, setStorageStatsLoading] = useState(false);
  const [storageSubTab, setStorageSubTab] = useState<'bin' | 'uploads'>('bin');
  const [storageUploads, setStorageUploads] = useState<StorageUploadItem[]>([]);
  const [storageUploadsLoading, setStorageUploadsLoading] = useState(false);
  const [storageBinSelected, setStorageBinSelected] = useState<string[]>([]);
  const [storageUploadsSelected, setStorageUploadsSelected] = useState<string[]>([]);
  const [storageBusy, setStorageBusy] = useState(false);
  const [readyImportEmail, setReadyImportEmail] = useState('order@shivnaresh.com');
  const [readyImportBusy, setReadyImportBusy] = useState(false);
  const [readyImportStatus, setReadyImportStatus] = useState('');
  const readyImportInputRef = useRef<HTMLInputElement>(null);

  /* UPI Gateway Admin State */
  const [gatewayOrders, setGatewayOrders] = useState<GatewayOrder[]>([]);
  const [gatewayStats, setGatewayStats] = useState<{
    totalOrders: number;
    totalRevenue: number;
    reviewCount: number;
    paidCount: number;
    pendingCount: number;
  }>({ totalOrders: 0, totalRevenue: 0, reviewCount: 0, paidCount: 0, pendingCount: 0 });
  const [gatewayAccounts, setGatewayAccounts] = useState<any[]>([]);
  const [gatewayLoading, setGatewayLoading] = useState(false);
  const [gatewayFilter, setGatewayFilter] = useState<'all' | 'review' | 'paid' | 'pending' | 'rejected'>('all');
  const [orderActionBusy, setOrderActionBusy] = useState<string | null>(null);

  /* Gateway Order Edit Modal State */
  const [editingGatewayOrder, setEditingGatewayOrder] = useState<GatewayOrder | null>(null);
  const [editGwStatus, setEditGwStatus] = useState<string>('paid');
  const [editGwPlanId, setEditGwPlanId] = useState<string>('pro');
  const [editGwAmount, setEditGwAmount] = useState<number>(0);
  const [editGwUtr, setEditGwUtr] = useState<string>('');
  const [editGwNote, setEditGwNote] = useState<string>('');
  const [savingGwOrder, setSavingGwOrder] = useState(false);
  const [gwOrderError, setGwOrderError] = useState('');

  /* Gateway Settings Form */
  const [gwUpiId, setGwUpiId] = useState('');
  const [gwPayeeName, setGwPayeeName] = useState('');
  const [gwPaytmMid, setGwPaytmMid] = useState('');
  const [gwUpiGatewayUrl, setGwUpiGatewayUrl] = useState('');
  const [gwUpiGatewayApiKey, setGwUpiGatewayApiKey] = useState('');
  const [gwBankAccountNumber, setGwBankAccountNumber] = useState('');
  const [gwBankIfsc, setGwBankIfsc] = useState('');
  const [gwBankAccountHolder, setGwBankAccountHolder] = useState('');
  const [gwBankName, setGwBankName] = useState('');
  const [savingGwSettings, setSavingGwSettings] = useState(false);
  const [gwSettingsStatus, setGwSettingsStatus] = useState<{ ok: boolean; message: string } | null>(null);

  /* Plan Pricing State */
  const isEditingPlansRef = useRef(false);
  const [planPrices, setPlanPrices] = useState<Record<string, {
    name?: string;
    priceUSD: number;
    priceINR?: number;
    credits: number;
    maxVideos?: number;
    maxModels?: number;
    photoshoots?: number;
    active?: boolean;
    deleted?: boolean;
  }>>(() => {
    try {
      const cached = localStorage.getItem('cached_plan_prices');
      if (cached) return JSON.parse(cached);
    } catch { }
    return {
      starter: { name: 'Starter Trial', priceUSD: 0, priceINR: 0, credits: 5, maxVideos: 1, maxModels: 3, photoshoots: 3 },
      ondemand: { name: 'On-Demand Growth', priceUSD: 49, priceINR: 0, credits: 200, maxVideos: 2, maxModels: 20, photoshoots: 20 },
      pro: { name: 'Pro Atelier', priceUSD: 149, priceINR: 0, credits: 500, maxVideos: 4, maxModels: 60, photoshoots: 60 },
      ultra: { name: 'Ultra Haute-Couture', priceUSD: 249, priceINR: 0, credits: 100, maxVideos: 20, maxModels: 100, photoshoots: 100 },
    };
  });
  const [savingPlans, setSavingPlans] = useState(false);
  const [planSaveStatus, setPlanSaveStatus] = useState<{ ok: boolean; message: string } | null>(null);

  /* Settings Form State */
  const [apiKey, setApiKey] = useState('');
  const [imgbbKey, setImgbbKey] = useState('');
  const [mongoUri, setMongoUri] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [defaultPrompt, setDefaultPrompt] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [resolution, setResolution] = useState('1k');
  const [generationMode, setGenerationMode] = useState('balanced');
  const [cloudinaryCloudName, setCloudinaryCloudName] = useState('');
  const [cloudinaryApiKey, setCloudinaryApiKey] = useState('');
  const [cloudinaryApiSecret, setCloudinaryApiSecret] = useState('');
  const [resendApiKey, setResendApiKey] = useState('');
  const [resendFromEmail, setResendFromEmail] = useState('');
  const [brevoApiKey, setBrevoApiKey] = useState('');
  const [testEmailBusy, setTestEmailBusy] = useState(false);
  const [testEmailMsg, setTestEmailMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [admin2faEnabled, setAdmin2faEnabled] = useState(false);
  const [developerImageUrl, setDeveloperImageUrl] = useState('');
  const [googleApiKey, setGoogleApiKey] = useState('');
  const [descriptionPrompt, setDescriptionPrompt] = useState('');
  const [headerLinks, setHeaderLinks] = useState<Record<string, boolean>>({
    home: true,
    design: true,
    pricing: true,
    about: true,
    contact: true,
    terms: true,
    startDesign: true,
  });
  const [savingHeaderLinks, setSavingHeaderLinks] = useState(false);

  /* Model Upload & Management State (Single or Multiple) */
  const [seasons, setSeasons] = useState<string[]>(['Summer', 'Winter']);
  const [uploadModelSeason, setUploadModelSeason] = useState<string>('Summer');
  const [adminSeasonFilter, setAdminSeasonFilter] = useState<string>('all');
  const [showNewSeasonModal, setShowNewSeasonModal] = useState<boolean>(false);
  const [newSeasonInput, setNewSeasonInput] = useState<string>('');
  const [updatingModelSeasonId, setUpdatingModelSeasonId] = useState<string | null>(null);

  const [uploadModelCat, setUploadModelCat] = useState('');
  const [isNewCat, setIsNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [uploadModelName, setUploadModelName] = useState('');
  const [uploadModelDataUrl, setUploadModelDataUrl] = useState('');
  const [selectedBatchModels, setSelectedBatchModels] = useState<Array<{ name: string; dataUrl: string; size: number }>>([]);
  const [uploadModelBusy, setUploadModelBusy] = useState(false);
  const [uploadModelProgress, setUploadModelProgress] = useState<{ current: number; total: number } | null>(null);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);
  const [deletingCategoryName, setDeletingCategoryName] = useState<string | null>(null);
  const [movingModelId, setMovingModelId] = useState<string | null>(null);
  const [draggedModel, setDraggedModel] = useState<{ id: string; name: string; currentCategory: string } | null>(null);
  const [dragOverCat, setDragOverCat] = useState<string | null>(null);
  const [modelMessage, setModelMessage] = useState('');
  const [renamingCategory, setRenamingCategory] = useState<string | null>(null);
  const [newCategoryRenameInput, setNewCategoryRenameInput] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const modelFileInput = useRef<HTMLInputElement>(null);
  const devPhotoFileRef = useRef<HTMLInputElement>(null);

  async function handleDevPhotoFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { dataUrl } = await compressImageForUpload(file, { maxDim: 1024, quality: 0.84 });
      setDevProfile((prev) => ({ ...prev, avatar: dataUrl }));
      setDeveloperImageUrl(dataUrl);
      const res = await api.upload(dataUrl, 'model', 'developer-avatar');
      if (res?.url) {
        setDevProfile((prev) => ({ ...prev, avatar: res.url }));
        setDeveloperImageUrl(res.url);
      }
    } catch (uploadErr) {
      console.warn('Developer photo background upload note:', uploadErr);
    }
  }

  /* Problem Logs State (Defaults to unresolved so resolved errors are not shown) */
  const [systemLogs, setSystemLogs] = useState<SystemLog[]>([]);
  const [unresolvedProblemsCount, setUnresolvedProblemsCount] = useState<number>(0);
  const [problemsLoading, setProblemsLoading] = useState(false);
  const [problemFilter, setProblemFilter] = useState<'all' | 'unresolved' | 'resolved'>('unresolved');
  const [showProblemAlertBanner, setShowProblemAlertBanner] = useState(true);
  const [copiedProblemId, setCopiedProblemId] = useState<string | null>(null);
  const [migratingCdn, setMigratingCdn] = useState(false);
  const [migrateStatus, setMigrateStatus] = useState('');

  async function handleMigrateHostedToCloudinary() {
    if (migratingCdn) return;
    if (!window.confirm('Migrate all MongoDB hosted_assets to Cloudinary?\n\nEach image is only removed from MongoDB AFTER Cloudinary confirms upload.')) return;
    setMigratingCdn(true);
    let totalMigrated = 0;
    let totalFailed = 0;
    try {
      while (true) {
        const res = await api.adminMigrateToCloudinary(8);
        if (!res.ok) {
          setMigrateStatus(res.message || 'Migration stopped.');
          break;
        }
        totalMigrated += res.migrated || 0;
        totalFailed += res.failed || 0;
        setMigrateStatus(`Migrated ${totalMigrated} · Failed ${totalFailed} · Remaining ${res.remaining}`);
        if (res.done || (res.migrated === 0 && res.failed === 0)) break;
        if (res.migrated === 0 && res.failed > 0) break;
      }
      void loadStorageStats();
    } catch (err: any) {
      setMigrateStatus(err?.message || 'Migration failed');
    } finally {
      setMigratingCdn(false);
    }
  }

  /* Data Collections & Custom Orders 3-Tab State (Receive, Send, Bin) */
  const [adminRequestsTab, setAdminRequestsTab] = useState<'receive' | 'send' | 'bin'>('receive');
  const [binRequests, setBinRequests] = useState<CustomRequest[]>([]);
  const [binDeliveries, setBinDeliveries] = useState<AdminDelivery[]>([]);
  const [binGenerations, setBinGenerations] = useState<AdminGeneration[]>([]);
  const [binUploads, setBinUploads] = useState<BinUploadItem[]>([]);
  const [binLoading, setBinLoading] = useState(false);
  const [binCount, setBinCount] = useState(0);
  const [customRequests, setCustomRequests] = useState<CustomRequest[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestFilter, setRequestFilter] = useState<'all' | 'queued' | 'in_progress' | 'delivered'>('all');
  const [downloadingZipId, setDownloadingZipId] = useState<string | null>(null);

  /* Admin Direct Dispatches to Client (Photos, Videos, Folders, Text, ZIP) */
  const [adminDeliveries, setAdminDeliveries] = useState<AdminDelivery[]>([]);
  const [adminDeliveriesLoading, setAdminDeliveriesLoading] = useState(false);
  const [dispatchRecipientId, setDispatchRecipientId] = useState('');
  const [dispatchType, setDispatchType] = useState<'photo' | 'video' | 'zip' | 'folder' | 'text'>('photo');
  const [dispatchTitle, setDispatchTitle] = useState('');
  const [dispatchMessage, setDispatchMessage] = useState('');
  const [dispatchFile, setDispatchFile] = useState<{ dataUrl: string; name: string; size: number; type: string } | null>(null);
  const [dispatchFiles, setDispatchFiles] = useState<{ dataUrl: string; name: string; size: number; type: string }[]>([]);
  const [dispatchAssets, setDispatchAssets] = useState<Array<{
    dataUrl: string;
    name: string;
    size: number;
    type: 'photo' | 'video' | 'zip' | 'folder';
    mimeType: string;
    preview?: string;
  }>>([]);
  const [dispatchFileUrl, setDispatchFileUrl] = useState('');
  const [dispatchSending, setDispatchSending] = useState(false);
  const [dispatchSuccess, setDispatchSuccess] = useState('');
  const [dispatchError, setDispatchError] = useState('');
  const dispatchFileInputRef = useRef<HTMLInputElement>(null);
  const dispatchPhotoInputRef = useRef<HTMLInputElement>(null);
  const dispatchVideoInputRef = useRef<HTMLInputElement>(null);
  const dispatchZipInputRef = useRef<HTMLInputElement>(null);
  const dispatchFolderInputRef = useRef<HTMLInputElement>(null);

  /* User Sets & Assets State (Admin View & Asset Picker for Dispatch) */
  const [adminUploadSetsList, setAdminUploadSetsList] = useState<UploadSet[]>([]);
  const [adminUploadSetsLoading, setAdminUploadSetsLoading] = useState(false);
  const [userSetsFilterUser, setUserSetsFilterUser] = useState<string>('all');
  const [userSetsSubTab, setUserSetsSubTab] = useState<'sets' | 'renders'>('sets');
  const [userSetsSearch, setUserSetsSearch] = useState('');
  const [showAssetPickerModal, setShowAssetPickerModal] = useState(false);
  const [assetPickerSubTab, setAssetPickerSubTab] = useState<'sets' | 'renders'>('sets');
  const [assetPickerSearch, setAssetPickerSearch] = useState('');
  const [selectedAssetUrls, setSelectedAssetUrls] = useState<Array<{ url: string; name: string; userId?: string; userEmail?: string }>>([]);
  const [bundlingZip, setBundlingZip] = useState(false);
  const [failedRenderIds, setFailedRenderIds] = useState<Set<string>>(new Set());

  const normalizeRenderUrl = (url: string) => {
    if (!url) return '';
    let clean = url.trim();
    try {
      const u = new URL(clean, 'http://localhost');
      if (u.searchParams.has('url')) {
        clean = u.searchParams.get('url') || clean;
      } else {
        clean = u.pathname;
      }
    } catch { }
    return (clean.split('?')[0].split('/').pop() || clean).toLowerCase().replace(/^fashn-/, '').replace(/-\d+\.[^.]+$/, '');
  };

  /* Reply Drawer / Modal State */
  const [selectedRequest, setSelectedRequest] = useState<CustomRequest | null>(null);
  const [replyMessage, setReplyMessage] = useState('');
  const [replyImageUrl, setReplyImageUrl] = useState('');
  const [replyAttachment, setReplyAttachment] = useState<{ dataUrl: string; name: string; size: number; type: string } | null>(null);
  const [replyStatus, setReplyStatus] = useState<'queued' | 'in_progress' | 'delivered'>('in_progress');
  const [replySaving, setReplySaving] = useState(false);
  const replyFileInput = useRef<HTMLInputElement>(null);

  /* User Management State */
  const [usersList, setUsersList] = useState<AdminUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState('');

  /* All Generations Ledger State */
  const [generationsList, setGenerationsList] = useState<AdminGeneration[]>([]);
  const [generationsTotal, setGenerationsTotal] = useState(0);
  const [generationsCreditsTotal, setGenerationsCreditsTotal] = useState(0);
  const [generationsSuccessCount, setGenerationsSuccessCount] = useState(0);
  const [generationsFailedCount, setGenerationsFailedCount] = useState(0);
  const [generationsProcessingCount, setGenerationsProcessingCount] = useState(0);
  const [generationsLoading, setGenerationsLoading] = useState(false);
  const [genSearch, setGenSearch] = useState('');
  const [genStatusFilter, setGenStatusFilter] = useState<'all' | 'completed' | 'failed' | 'processing' | 'refunded'>('all');
  const [genTypeFilter, setGenTypeFilter] = useState<'all' | 'tryon' | 'model-swap' | 'video' | 'edited'>('all');
  const [genFolderTab, setGenFolderTab] = useState<'fashn' | 'uploaded' | 'ready'>('fashn');
  const [refundingGenId, setRefundingGenId] = useState<string | null>(null);
  const [previewGenItem, setPreviewGenItem] = useState<AdminGeneration | null>(null);

  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [host, setHost] = useState<HostStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  /* Preview Lightbox */
  const [lightboxImg, setLightboxImg] = useState<string | null>(null);

  /* 2FA Login State for Admin Gate */
  const [admin2FaStep, setAdmin2FaStep] = useState<'password' | 'otp'>('password');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminOtp, setAdminOtp] = useState('');
  const [admin2FaBusy, setAdmin2FaBusy] = useState(false);
  const [admin2FaError, setAdmin2FaError] = useState('');
  const [admin2FaSuccess, setAdmin2FaSuccess] = useState('');
  const [adminOtpTimer, setAdminOtpTimer] = useState(180);

  /* Admin Forgot Password via Email OTP State */
  const [adminForgotMode, setAdminForgotMode] = useState<'none' | 'verify'>('none');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotMsg, setForgotMsg] = useState('');
  const [forgotError, setForgotError] = useState('');

  /* Individual User Edits State */
  const [userRowEdits, setUserRowEdits] = useState<Record<string, {
    tier?: string;
    credits?: number;
    maxVideos?: number;
    maxModels?: number;
    creditsLocked?: boolean;
    creditOwnerId?: string;
    watermarkAccess?: boolean;
    allowedTabs?: string[];
    features?: { hd2k?: boolean; fivePose?: boolean; video?: boolean; customRequests?: boolean; canViewAllAssets?: boolean };
    saving?: boolean;
    saved?: boolean;
  }>>({});

  /* Developer Profile & Contact State */
  const [devProfile, setDevProfile] = useState({
    name: 'Pawan Kumar',
    college: 'ARSD College, University of Delhi',
    degree: 'B.Sc. Computer Science',
    year: '3rd Year Student',
    email: 'lpawankumar015221684@gmail.com',
    mobile: '6398743132',
    bio: '',
    avatar: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);

  /* Fashn Live Credits State */
  const [fashnCredits, setFashnCredits] = useState<FashnCredits | null>(null);
  const [fashnCreditsLoading, setFashnCreditsLoading] = useState(false);

  useEffect(() => {
    if (admin2FaStep !== 'otp' || adminOtpTimer <= 0) return;
    const interval = setInterval(() => {
      setAdminOtpTimer((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [admin2FaStep, adminOtpTimer]);

  const loadFashnCredits = async (silent: boolean | unknown = false) => {
    const isSilent = silent === true;
    if (!isSilent) setFashnCreditsLoading(true);
    try {
      const res = await api.adminFashnCredits();
      if (res && typeof res.total === 'number') {
        setFashnCredits(res);
      }
    } catch {
      // ignore
    } finally {
      if (!isSilent) setFashnCreditsLoading(false);
    }
  };

  const [storageStatus, setStorageStatus] = useState<{
    disk: { generatedCount: number; generatedHuman: string; dataHuman: string };
    database: { connected: boolean; dataSizeHuman: string; storageSizeHuman: string; collections: number };
    hosted: { totalHostedImages: number };
  } | null>(null);

  const loadStorageStatus = async () => {
    try {
      const res = await api.getAdminStorageStatus();
      setStorageStatus(res);
    } catch { }
  };

  const handleSendAdminOtp = async () => {
    setAdmin2FaBusy(true);
    setAdmin2FaError('');
    setAdmin2FaSuccess('');
    try {
      const res = await api.adminSendOtp();
      setAdmin2FaStep('otp');
      setAdminOtpTimer(600);
      if (res.emergencyOtp) {
        setAdminOtp(res.emergencyOtp);
        setAdmin2FaSuccess(`2FA Code: ${res.emergencyOtp}`);
      } else {
        setAdmin2FaSuccess(res.message || '6-digit authorization code dispatched to the configured admin email');
      }
    } catch (err: any) {
      setAdmin2FaError(err.message || 'Failed to dispatch 2FA verification code. Please try again.');
      setAdmin2FaStep('otp');
      setAdminOtpTimer(600);
    } finally {
      setAdmin2FaBusy(false);
    }
  };

  const handleAdminStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdmin2FaBusy(true);
    setAdmin2FaError('');
    setAdmin2FaSuccess('');
    const adminEmail = String(me?.email || '').trim().toLowerCase();
    if (!adminEmail) {
      setAdmin2FaError('Please sign in with the administrator account first.');
      setAdmin2FaBusy(false);
      return;
    }
    try {
      const res = await api.adminLoginStep1({
        email: adminEmail,
        password: adminPassword,
      });
      if (res.token) {
        setToken(res.token);
        if (res.user) setMe(res.user);
        setAccess({ claimed: true, signedIn: true, admin: true, email: res.user?.email || adminEmail, requires2fa: false, isPrimaryAdmin: true });
        setAdmin2FaSuccess('Administrator verified! Unlocking terminal…');
        void loadSettings();
        void loadCustomRequests();
        void loadUsers();
        void loadSystemLogs();
        void loadFashnCredits();
        void loadStorageStatus();
        return;
      }
      setAdmin2FaStep('otp');
      setAdminOtpTimer(600);
      if (res.emergencyOtp) {
        setAdminOtp(res.emergencyOtp);
        setAdmin2FaSuccess(`Emergency 2FA Code: ${res.emergencyOtp} (Email note: ${res.deliveryNote || 'Check Spam folder'})`);
      } else {
        setAdmin2FaSuccess(res.message || '2FA code sent to your admin email (Check Inbox and Spam)');
      }
    } catch (err: any) {
      setAdmin2FaError(err.message || 'Incorrect administrator password.');
    } finally {
      setAdmin2FaBusy(false);
    }
  };

  const handleRequestForgotOtp = async () => {
    setForgotBusy(true);
    setForgotError('');
    setForgotMsg('');
    const adminEmail = String(me?.email || '').trim().toLowerCase();
    if (!adminEmail) {
      setForgotError('Please sign in with the administrator account first.');
      setForgotBusy(false);
      return;
    }
    try {
      const res = await api.forgotPassword(adminEmail);
      setAdminForgotMode('verify');
      if (res.emergencyOtp) {
        setForgotOtp(res.emergencyOtp);
        setForgotMsg(`Emergency Code: ${res.emergencyOtp} (Email note: ${res.deliveryNote || 'Check Spam folder'})`);
      } else {
        setForgotMsg(res.message || 'Password reset OTP sent to your admin email (Check Inbox and Spam)');
      }
    } catch (err: any) {
      setForgotError(err.message || 'Failed to dispatch reset code');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleVerifyForgotOtpAndReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forgotOtp.length !== 6 || !forgotNewPassword) {
      setForgotError('Please enter 6-digit OTP and new password.');
      return;
    }
    setForgotBusy(true);
    setForgotError('');
    setForgotMsg('');
    const adminEmail = String(me?.email || '').trim().toLowerCase();
    if (!adminEmail) {
      setForgotError('Please sign in with the administrator account first.');
      setForgotBusy(false);
      return;
    }
    try {
      const otpRes = await api.verifyOtp(adminEmail, forgotOtp);
      await api.resetPassword(otpRes.resetToken, forgotNewPassword);
      setAdminForgotMode('none');
      setAdminPassword(forgotNewPassword);
      setAdmin2FaSuccess('Admin password updated successfully! Please sign in with your new password.');
    } catch (err: any) {
      setForgotError(err.message || 'Password reset failed');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleAdminStep2 = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdmin2FaBusy(true);
    setAdmin2FaError('');
    const adminEmail = String(me?.email || '').trim().toLowerCase();
    if (!adminEmail) {
      setAdmin2FaError('Please sign in with the administrator account first.');
      setAdmin2FaBusy(false);
      return;
    }
    try {
      const res = await api.adminLoginStep2({
        email: adminEmail,
        otp: adminOtp,
      });
      setToken(res.token);
      setMe(res.user);
      setAccess((prev) => (prev ? { ...prev, admin: true, requires2fa: false } : null));
      setAdmin2FaSuccess('2FA verified successfully! Unlocking terminal…');
      void loadSettings();
      void loadCustomRequests();
      void loadUsers();
      void loadSystemLogs();
      void loadFashnCredits();
      void loadStorageStatus();
    } catch (err: any) {
      setAdmin2FaError(err.message || 'Invalid or expired 2FA code.');
    } finally {
      setAdmin2FaBusy(false);
    }
  };

  async function loadSettings() {
    const [s, m] = await Promise.all([api.adminSettings(), api.models()]);
    setSettings(s);
    updateCategoriesAndCache(m.categories);
    if (m.seasons && m.seasons.length > 0) {
      setSeasons(m.seasons);
    }
    setDefaultPrompt(s.defaultPrompt);
    setDefaultModel(s.defaultModel);
    setResolution(s.resolution || '1k');
    setGenerationMode(s.generationMode === 'fast' ? 'balanced' : (s.generationMode || 'balanced'));
    setGoogleClientId(s.googleClientId);
    setCloudinaryCloudName(s.cloudinaryCloudName || '');
    setResendFromEmail(s.resendFromEmail || 'PixelJadu AI Studio <onboarding@resend.dev>');
    setAdmin2faEnabled(Boolean(s.admin2faEnabled));
    setDeveloperImageUrl(s.developerImageUrl || '');
    if ((s as any).descriptionPrompt) setDescriptionPrompt((s as any).descriptionPrompt);
    if (s.headerLinks && typeof s.headerLinks === 'object') {
      setHeaderLinks((prev) => ({ ...prev, ...s.headerLinks }));
    }
    if (s.featureControls) {
      setFeatureControls({
        mySetTabs: { ...DEFAULT_FEATURE_CONTROLS.mySetTabs, ...(s.featureControls.mySetTabs || {}) },
        features: { ...DEFAULT_FEATURE_CONTROLS.features, ...(s.featureControls.features || {}) },
      });
    }
    if (s.plans && !isEditingPlansRef.current) {
      setPlanPrices((prev) => ({
        ...prev,
        ...s.plans,
      }));
      try {
        localStorage.setItem('cached_plan_prices', JSON.stringify(s.plans));
      } catch { }
    }
    try {
      const dp = await api.developerProfile();
      if (dp.name) {
        setDevProfile({
          name: dp.name || 'Pawan Kumar',
          college: dp.college || 'ARSD College, University of Delhi',
          degree: dp.degree || 'B.Sc. Computer Science',
          year: dp.year || '3rd Year Student',
          email: dp.email || 'lpawankumar015221684@gmail.com',
          mobile: dp.mobile || '6398743132',
          bio: dp.bio || '',
          avatar: dp.avatar || s.developerImageUrl || '',
        });
      }
    } catch {
      /* ignore */
    }
    if (!uploadModelCat) {
      setUploadModelCat('Summer');
    }
  }

  async function loadCustomRequests(silent: boolean | unknown = false) {
    const isSilent = silent === true;
    if (!isSilent) setRequestsLoading(true);
    try {
      setCustomRequests((await api.adminCustomRequests()).items);
    } catch {
      /* non-fatal */
    } finally {
      if (!isSilent) setRequestsLoading(false);
    }
  }

  async function loadAdminDeliveries(silent: boolean | unknown = false) {
    const isSilent = silent === true;
    if (!isSilent) setAdminDeliveriesLoading(true);
    try {
      const res = await api.getAdminDeliveries();
      setAdminDeliveries(res.items || []);
    } catch {
      /* non-fatal */
    } finally {
      if (!isSilent) setAdminDeliveriesLoading(false);
    }
  }

  async function loadUsers(silent: boolean | unknown = false) {
    const isSilent = silent === true;
    if (!isSilent) setUsersLoading(true);
    try {
      setUsersList((await api.adminUsers()).items);
    } catch {
      /* non-fatal */
    } finally {
      if (!isSilent) setUsersLoading(false);
    }
  }

  async function loadSystemLogs() {
    setProblemsLoading(true);
    try {
      const data = await api.systemLogs();
      setSystemLogs(data.logs || []);
      setUnresolvedProblemsCount(data.unresolvedCount || 0);
    } catch {
      /* non-fatal */
    } finally {
      setProblemsLoading(false);
    }
  }

  async function loadGenerations(silent: boolean | unknown = false) {
    const isSilent = silent === true;
    if (!isSilent) setGenerationsLoading(true);
    try {
      const res = await api.adminGenerations();
      setGenerationsList(res.items || []);
      setGenerationsTotal(res.total || 0);
      setGenerationsCreditsTotal(res.totalCreditsDeducted || 0);
      setGenerationsSuccessCount(res.successCount || 0);
      setGenerationsFailedCount(res.failedCount || 0);
      setGenerationsProcessingCount(res.processingCount || 0);
    } catch {
      /* non-fatal */
    } finally {
      if (!isSilent) setGenerationsLoading(false);
    }
  }

  async function handleRefundGeneration(gen: AdminGeneration) {
    if (!confirm(`Refund ${gen.creditsUsed} credit(s) back to ${gen.userEmail || 'user'}?`)) return;
    setRefundingGenId(gen.id);
    try {
      const res = await api.adminRefundGeneration(gen.id);
      alert(`✓ Successfully refunded ${res.refundedCredits} credits to ${res.userEmail}! User new balance: ${res.newBalance}`);
      await Promise.allSettled([loadGenerations(), loadUsers()]);
    } catch (err: any) {
      alert(err.message || 'Failed to refund generation');
    } finally {
      setRefundingGenId(null);
    }
  }

  async function handleDeleteGeneration(id: string) {
    if (!confirm('Delete this generation record?')) return;
    setGenerationsList((prev) => prev.filter((g) => g.id !== id));
    try {
      await api.adminDeleteGeneration(id);
      await loadGenerations(true);
    } catch (err: any) {
      await loadGenerations(true);
      alert(err.message || 'Failed to delete generation');
    }
  }

  async function loadAdminUploadSets(silent: boolean | unknown = false) {
    if (silent !== true) setAdminUploadSetsLoading(true);
    try {
      const res = await api.adminUploadSets();
      setAdminUploadSetsList(res.items || []);
    } catch (e) {
      console.warn('Failed to load admin upload sets:', e);
    } finally {
      if (silent !== true) setAdminUploadSetsLoading(false);
    }
  }

  function handleUseAssetInDelivery(assetUrl: string, assetTitle: string, targetUserId?: string, targetUserEmail?: string) {
    setActiveTab('requests');
    setAdminRequestsTab('send');
    if (targetUserId) {
      setDispatchRecipientId(targetUserId);
    } else if (targetUserEmail) {
      const u = usersList.find((x) => x.email === targetUserEmail);
      if (u) setDispatchRecipientId(u.id);
    }
    setDispatchType('photo');
    setDispatchTitle(assetTitle || 'Finished Photo Render');
    setDispatchFileUrl(assetUrl);
    setDispatchFiles([{
      dataUrl: assetUrl,
      name: (assetTitle || 'render').toLowerCase().replace(/[^a-z0-9_-]/g, '-') + '.png',
      size: 500000,
      type: 'image/png',
    }]);
    setShowAssetPickerModal(false);
  }

  async function handleBundleAssetsToZip(assets: { url: string; name: string }[], targetUserId?: string, targetUserEmail?: string) {
    if (!assets || assets.length === 0) return;
    setBundlingZip(true);
    try {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      for (let i = 0; i < assets.length; i++) {
        const a = assets[i];
        try {
          const resp = await fetch(a.url);
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            zip.file(a.name || `photo_${i + 1}.png`, buf);
          }
        } catch { }
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64 = reader.result as string;
        setActiveTab('requests');
        setAdminRequestsTab('send');
        if (targetUserId) {
          setDispatchRecipientId(targetUserId);
        } else if (targetUserEmail) {
          const u = usersList.find((x) => x.email === targetUserEmail);
          if (u) setDispatchRecipientId(u.id);
        }
        setDispatchType('zip');
        setDispatchTitle('ZIP Package of Finished Assets');
        setDispatchFile({
          dataUrl: base64,
          name: `assets_bundle_${Date.now().toString(36)}.zip`,
          size: zipBlob.size,
          type: 'application/zip',
        });
        setShowAssetPickerModal(false);
      };
      reader.readAsDataURL(zipBlob);
    } catch (e: any) {
      alert(`Could not create ZIP: ${e.message || e}`);
    } finally {
      setBundlingZip(false);
    }
  }

  async function loadHost() {
    try {
      setHost(await api.hostStatus());
    } catch {
      /* admin not signed in yet */
    }
  }

  useEffect(() => {
    if (!access?.admin) return;
    void loadHost();
  }, [access?.admin]);

  // Live polling for diagnostics & technical problems (paused when tab hidden)
  useEffect(() => {
    if (!access?.admin) return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadSystemLogs();
    }, 45000);
    return () => clearInterval(timer);
  }, [access?.admin]);

  // Auto-load Storage tab data when opened
  useEffect(() => {
    if (access?.admin && activeTab === 'storage') {
      void loadStorageStats();
      void loadStorageUploads();
      void loadBin();
    }
  }, [access?.admin, activeTab]);

  // Auto-mark received requests as read when admin is viewing them
  useEffect(() => {
    if (activeTab === 'requests' && adminRequestsTab === 'receive') {
      const hasUnread = customRequests.some((r) => r.readByAdmin === false);
      if (hasUnread) {
        void api.markAdminRequestsRead().then(() => {
          setCustomRequests((prev) => prev.map((r) => ({ ...r, readByAdmin: true })));
        }).catch(() => { });
      }
    }
  }, [activeTab, adminRequestsTab, customRequests]);

  useEffect(() => {
    if (!host?.running) return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadHost();
    }, 2000);
    return () => clearInterval(timer);
  }, [host?.running]);

  useEffect(() => {
    (async () => {
      try {
        const [session, a] = await Promise.all([api.me(), api.adminAccess()]);
        setMe(session.user);
        setAccess(a);
        if (!a.signedIn) {
          window.location.replace('/login?next=%2Fadmin');
          return;
        }
        if (a.admin) {
          void Promise.allSettled([
            loadSettings(),
            loadCustomRequests(),
            loadUsers(),
            loadSystemLogs(),
            loadFashnCredits(),
            loadGenerations(),
            loadGatewayData(),
            loadAdminDeliveries(),
            loadAdminUploadSets(),
            loadBin(),
          ]);
        }
      } catch {
        setStatus('Backend not reachable — start it with `npm run api`.');
      }
    })();
  }, []);

  // 30-second silent auto-refresh (only when tab is visible) to conserve Vercel Fluid CPU
  useEffect(() => {
    if (!access?.admin) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void Promise.allSettled([
        loadFashnCredits(true),
        loadUsers(true),
        loadGenerations(true),
        loadAdminUploadSets(true),
        loadCustomRequests(true),
        loadAdminDeliveries(true),
        loadGatewayData(true),
      ]);
    }, 30000);
    return () => clearInterval(interval);
  }, [access?.admin]);

  const prevAlertsRef = useRef<{ requests: number; reviews: number; queries: number }>({ requests: -1, reviews: -1, queries: -1 });
  const notifiedRequestIdsRef = useRef<Set<string>>(
    (() => {
      try {
        const saved = JSON.parse(localStorage.getItem('sn_admin_notified_reqs') || '[]');
        return new Set(Array.isArray(saved) ? saved : []);
      } catch {
        return new Set();
      }
    })()
  );

  useEffect(() => {
    if ('Notification'in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => { });
    }
    api.adminGetTabVisibility().then((res) => {
      if (Array.isArray(res?.allowedTabs) && res.allowedTabs.length > 0) {
        setGlobalAllowedTabs(res.allowedTabs);
      }
    }).catch(() => { });
  }, []);

  useEffect(() => {
    if (!access?.admin) return;
    const prev = prevAlertsRef.current;
    const unreadList = customRequests.filter((r) => r.readByAdmin === false);
    const unreadReqs = unreadList.length;
    const currentQueries = usersList.filter((u) => u.photoshootOffer?.status === 'queried').length;

    // Initial load: record baseline & mark already-loaded IDs so they don't repeat
    if (prev.requests === -1) {
      prevAlertsRef.current = {
        requests: unreadReqs,
        reviews: gatewayStats.reviewCount,
        queries: currentQueries,
      };
      return;
    }

    // New custom requests received (only notify once per unique request ID)
    const newlyUnread = unreadList.filter((r) => r.id && !notifiedRequestIdsRef.current.has(r.id));
    if (newlyUnread.length > 0) {
      newlyUnread.forEach((r) => notifiedRequestIdsRef.current.add(r.id));
      try {
        localStorage.setItem('sn_admin_notified_reqs', JSON.stringify(Array.from(notifiedRequestIdsRef.current).slice(-200)));
      } catch { }
      sendAdminNotification(
        'New Custom Order Received!',
        `${newlyUnread.length} new custom tailoring request${newlyUnread.length > 1 ? 's' : ''} received from client.`
      );
    }

    // New UPI payment proof submitted
    if (gatewayStats.reviewCount > prev.reviews) {
      sendAdminNotification(
        'New Payment Submitted!',
        'New UPI payment proof submitted for verification in Payments & UPI tab.'
      );
    }

    // New photoshoot query submitted
    if (currentQueries > prev.queries) {
      sendAdminNotification(
        'Photoshoot Quota Inquiry!',
        'A user submitted an inquiry regarding photoshoot quota.'
      );
    }

    prevAlertsRef.current = {
      requests: unreadReqs,
      reviews: gatewayStats.reviewCount,
      queries: currentQueries,
    };
  }, [customRequests, gatewayStats.reviewCount, usersList, access?.admin]);

  async function loadGatewayData(silent: boolean | unknown = false) {
    const isSilent = silent === true;
    if (!isSilent) setGatewayLoading(true);
    try {
      const [ordersRes, settingsRes] = await Promise.all([
        api.adminGatewayOrders(),
        api.adminGatewaySettings(),
      ]);
      if (ordersRes?.success) {
        setGatewayOrders(ordersRes.orders || []);
        if (ordersRes.stats) setGatewayStats(ordersRes.stats);
        if (ordersRes.accounts) setGatewayAccounts(ordersRes.accounts);
      }
      if (settingsRes?.success) {
        setGwUpiId(settingsRes.upiId || '');
        setGwPayeeName(settingsRes.payeeName || '');
        setGwPaytmMid(settingsRes.paytmMidMasked || settingsRes.paytmMid || '');
        setGwUpiGatewayUrl(settingsRes.upiGatewayUrl || '');
        setGwUpiGatewayApiKey(settingsRes.upiGatewayApiKeyMasked || settingsRes.upiGatewayApiKey || '');
        const bank = settingsRes.accounts?.find((ac: any) => ac.provider === 'bank')?.bank_details;
        if (bank) {
          setGwBankAccountNumber(bank.accountNumber || '');
          setGwBankIfsc(bank.ifsc || '');
          setGwBankAccountHolder(bank.accountHolder || '');
          setGwBankName(bank.bankName || '');
        }
      }
      try {
        const pRes = await api.plans();
        if (pRes?.plans && !isEditingPlansRef.current) {
          setPlanPrices((prev) => ({ ...prev, ...pRes.plans }));
          try {
            localStorage.setItem('cached_plan_prices', JSON.stringify(pRes.plans));
          } catch { }
        }
      } catch { }
    } catch (err: any) {
      console.warn('Failed to load gateway data:', err);
    } finally {
      if (!isSilent) setGatewayLoading(false);
    }
  }

  async function handleSavePlanPrices(pricesToSave?: typeof planPrices) {
    const payload = pricesToSave || planPrices;
    setSavingPlans(true);
    setPlanSaveStatus(null);
    try {
      const res = await api.adminUpdatePlans(payload);
      if (res?.plans) {
        setPlanPrices(res.plans);
        setSettings((prev: any) => (prev ? { ...prev, plans: res.plans } : prev));
        try {
          localStorage.setItem('cached_plan_prices', JSON.stringify(res.plans));
        } catch { }
      }
      isEditingPlansRef.current = false;
      setPlanSaveStatus({ ok: true, message: res.message || 'Plan prices and photoshoot limits saved permanently!' });
      setTimeout(() => setPlanSaveStatus(null), 5000);
    } catch (err: any) {
      setPlanSaveStatus({ ok: false, message: err?.message || 'Failed to update plan prices.' });
    } finally {
      setSavingPlans(false);
    }
  }

  async function handleApproveGatewayOrder(orderNo: string) {
    setOrderActionBusy(orderNo);
    try {
      const res = await api.adminApproveGatewayOrder(orderNo);
      if (res?.success) {
        void loadGatewayData();
        void loadUsers();
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to approve order');
    } finally {
      setOrderActionBusy(null);
    }
  }

  function handleStartEditGatewayOrder(ord: GatewayOrder) {
    setEditingGatewayOrder(ord);
    setEditGwStatus(ord.status);
    setEditGwPlanId(ord.plan_id);
    setEditGwAmount(ord.amount);
    setEditGwUtr(ord.utr || ord.customer_utr || '');
    setEditGwNote(ord.review_note || '');
    setGwOrderError('');
  }

  async function handleSaveGatewayOrderEdit() {
    if (!editingGatewayOrder) return;
    setSavingGwOrder(true);
    setGwOrderError('');
    try {
      await api.adminUpdateGatewayOrder(editingGatewayOrder.order_no, {
        status: editGwStatus,
        plan_id: editGwPlanId,
        amount: editGwAmount,
        utr: editGwUtr.trim(),
        review_note: editGwNote.trim(),
      });
      setEditingGatewayOrder(null);
      void loadGatewayData();
    } catch (err: any) {
      setGwOrderError(err?.message || 'Failed to update transaction');
    } finally {
      setSavingGwOrder(false);
    }
  }

  async function handleDeleteGatewayOrder(orderNo: string) {
    if (!window.confirm(`Are you sure you want to permanently delete transaction #${orderNo}? This cannot be undone.`)) return;
    setSavingGwOrder(true);
    try {
      await api.adminDeleteGatewayOrder(orderNo);
      setEditingGatewayOrder(null);
      void loadGatewayData();
    } catch (err: any) {
      alert(err?.message || 'Failed to delete transaction');
    } finally {
      setSavingGwOrder(false);
    }
  }

  async function handleRejectGatewayOrder(orderNo: string) {
    const reason = window.prompt('Enter optional rejection note for this payment:', 'UTR could not be verified on bank statement');
    if (reason === null) return;
    setOrderActionBusy(orderNo);
    try {
      const res = await api.adminRejectGatewayOrder(orderNo, reason);
      if (res?.success) {
        void loadGatewayData();
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to reject order');
    } finally {
      setOrderActionBusy(null);
    }
  }

  async function handleSaveGatewaySettings() {
    setSavingGwSettings(true);
    setGwSettingsStatus(null);
    try {
      const patch: Record<string, unknown> = {
        upiId: gwUpiId.trim(),
        payeeName: gwPayeeName.trim(),
        bankDetails: {
          accountNumber: gwBankAccountNumber.trim(),
          ifsc: gwBankIfsc.trim(),
          accountHolder: gwBankAccountHolder.trim(),
          bankName: gwBankName.trim(),
        },
        plans: planPrices,
      };
      if (gwPaytmMid && !gwPaytmMid.includes('•••')) {
        patch.paytmMid = gwPaytmMid.trim();
      }
      if (gwUpiGatewayUrl) {
        patch.upiGatewayUrl = gwUpiGatewayUrl.trim();
      }
      if (gwUpiGatewayApiKey && !gwUpiGatewayApiKey.includes('•••')) {
        patch.upiGatewayApiKey = gwUpiGatewayApiKey.trim();
      }
      const res = await api.saveAdminGatewaySettings(patch);
      await api.adminUpdatePlans(planPrices).catch(() => { });
      isEditingPlansRef.current = false;
      setGwSettingsStatus({ ok: true, message: res.message || 'Payment settings saved successfully!' });
      void loadGatewayData();
    } catch (err: any) {
      setGwSettingsStatus({ ok: false, message: err?.message || 'Failed to save gateway settings' });
    } finally {
      setSavingGwSettings(false);
    }
  }

  async function saveSettings() {
    setSaving(true);
    setStatus('');
    try {
      const saved: string[] = [];
      const cleanKey = apiKey.trim();
      const validApiKey = cleanKey && !cleanKey.includes('•') && !cleanKey.includes('*') && cleanKey.startsWith('fa-') && cleanKey.length >= 12 ? cleanKey : undefined;

      const cleanImgbb = imgbbKey.trim();
      const validImgbb = cleanImgbb && !cleanImgbb.includes('•') ? cleanImgbb : undefined;

      const cleanMongo = mongoUri.trim();
      const validMongo = cleanMongo && !cleanMongo.includes('••••') ? cleanMongo : undefined;

      const cleanSecret = googleClientSecret.trim();
      const validSecret = cleanSecret && !cleanSecret.includes('•') ? cleanSecret : undefined;

      const cleanCldKey = cloudinaryApiKey.trim();
      const validCldKey = cleanCldKey && !cleanCldKey.includes('•') ? cleanCldKey : undefined;

      const cleanCldSec = cloudinaryApiSecret.trim();
      const validCldSec = cleanCldSec && !cleanCldSec.includes('•') ? cleanCldSec : undefined;

      const cleanResend = resendApiKey.trim();
      const validResend = cleanResend && !cleanResend.includes('•') ? cleanResend : undefined;

      const cleanBrevo = brevoApiKey.trim();
      const validBrevo = cleanBrevo && !cleanBrevo.includes('•') ? cleanBrevo : undefined;

      if (validApiKey) saved.push('Render Key');
      if (validImgbb) saved.push('ImgBB');
      if (validMongo) saved.push('MongoDB');
      if (googleClientId.trim() || validSecret) saved.push('Google');
      if (cloudinaryCloudName.trim() || validCldKey) saved.push('Cloudinary');
      if (validResend || resendFromEmail.trim()) saved.push('Resend');
      if (validBrevo) saved.push('Brevo Email API');
      const validGoogleKey = googleApiKey.trim().startsWith('●') || googleApiKey.trim().startsWith('•') ? undefined : googleApiKey.trim() || undefined;
      if (validGoogleKey) saved.push('Google Gemini API Key');
      if (descriptionPrompt.trim()) saved.push('Description Default Prompt');
      saved.push('2FA & Defaults');

      await api.saveAdminSettings({
        apiKey: validApiKey,
        imgbbKey: validImgbb,
        mongoUri: validMongo,
        googleClientId: googleClientId.trim() || undefined,
        googleClientSecret: validSecret,
        googleApiKey: validGoogleKey,
        descriptionPrompt: descriptionPrompt.trim() || undefined,
        defaultPrompt,
        defaultModel,
        resolution,
        generationMode,
        cloudinaryCloudName: cloudinaryCloudName.trim() || undefined,
        cloudinaryApiKey: validCldKey,
        cloudinaryApiSecret: validCldSec,
        resendApiKey: validResend,
        resendFromEmail: resendFromEmail.trim() || undefined,
        brevoApiKey: validBrevo,
        admin2faEnabled,
        developerImageUrl: developerImageUrl.trim() || undefined,
        headerLinks,
        featureControls,
        plans: planPrices,
      });

      setApiKey('');
      setImgbbKey('');
      setMongoUri('');
      setGoogleClientSecret('');
      setCloudinaryApiKey('');
      setCloudinaryApiSecret('');
      setResendApiKey('');
      setBrevoApiKey('');
      setGoogleApiKey('');
      const freshSettings = await api.adminSettings().catch(() => null);
      if (freshSettings) {
        setSettings(freshSettings);
        if ((freshSettings as any).descriptionPrompt) setDescriptionPrompt((freshSettings as any).descriptionPrompt);
      }
      setStatus(`✓ Saved successfully: ${saved.join('· ')}`);
      setTimeout(() => setStatus(''), 4500);
    } catch (e) {
      setStatus(`Error: ${e instanceof Error ? e.message : 'Save failed'}`);
    } finally {
      setSaving(false);
    }
  }

  const handleTestEmail = async () => {
    setTestEmailBusy(true);
    setTestEmailMsg(null);
    try {
      const res = await api.adminTestEmail();
      setTestEmailMsg({
        ok: res.ok,
        text: res.ok
          ? `✓ Live email dispatched to configured admin email via ${res.provider}! (ID: ${res.id}). Check Inbox & Spam.`
          : `✗ Email delivery failed: ${res.error || res.message}`,
      });
    } catch (err: any) {
      setTestEmailMsg({ ok: false, text: `✗ Test failed: ${err.message}` });
    } finally {
      setTestEmailBusy(false);
    }
  };

  /* Model Upload Handlers (Single or Batch Multi-Select) */
  async function handleUploadModel(e: React.FormEvent) {
    e.preventDefault();
    const finalCat = isNewCat ? newCatName.trim() : uploadModelCat.trim();
    if (!finalCat) {
      setModelMessage('Please select or specify a category name.');
      return;
    }

    const hasBatch = selectedBatchModels.length > 0;
    if (!hasBatch && (!uploadModelName.trim() || !uploadModelDataUrl)) {
      setModelMessage('Please choose or drop image file(s) and specify a model name.');
      return;
    }

    setUploadModelBusy(true);
    setModelMessage('');
    try {
      if (hasBatch && selectedBatchModels.length > 1) {
        setUploadModelProgress({ current: 0, total: selectedBatchModels.length });
        await api.uploadAdminModel({
          category: finalCat,
          season: uploadModelSeason,
          models: selectedBatchModels.map((m) => ({ name: m.name, imageData: m.dataUrl, season: uploadModelSeason })),
        });
        setModelMessage(`✓ Successfully added all ${selectedBatchModels.length} models into category "${finalCat}" (Season: ${uploadModelSeason || 'All Seasons'}).`);
      } else {
        const item = selectedBatchModels[0] || { name: uploadModelName.trim(), dataUrl: uploadModelDataUrl };
        await api.uploadAdminModel({
          category: finalCat,
          season: uploadModelSeason,
          name: item.name || uploadModelName.trim(),
          imageData: item.dataUrl || uploadModelDataUrl,
        });
        setModelMessage(`✓ Successfully added model "${item.name || uploadModelName}"into category "${finalCat}" (Season: ${uploadModelSeason || 'All Seasons'}).`);
      }
      setUploadModelName('');
      setUploadModelDataUrl('');
      setSelectedBatchModels([]);
      setIsNewCat(false);
      setNewCatName('');
      if (modelFileInput.current) {
        modelFileInput.current.value = '';
      }
      const freshModels = await api.models(true);
      updateCategoriesAndCache(freshModels.categories);
      if (freshModels.seasons) setSeasons(freshModels.seasons);
      setTimeout(() => setModelMessage(''), 6000);
    } catch (err: any) {
      setModelMessage(err.message || 'Could not upload model(s).');
    } finally {
      setUploadModelBusy(false);
      setUploadModelProgress(null);
    }
  }

  async function handleUpdateModelSeason(modelId: string, season: string) {
    setUpdatingModelSeasonId(modelId);
    try {
      await api.updateModelSeason({ id: modelId, season: season === 'All Seasons' ? '' : season });
      // Optimistically update local categories state
      setCategories((prev) =>
        prev.map((cat) => ({
          ...cat,
          items: cat.items.map((item) => (item.id === modelId ? { ...item, season: season === 'All Seasons' ? '' : season } : item)),
        }))
      );
      const fresh = await api.models();
      updateCategoriesAndCache(fresh.categories);
      if (fresh.seasons) setSeasons(fresh.seasons);
    } catch (err: any) {
      alert('Could not update model season: '+ err.message);
    } finally {
      setUpdatingModelSeasonId(null);
    }
  }

  async function handleCreateSeason(e: React.FormEvent) {
    e.preventDefault();
    const name = newSeasonInput.trim();
    if (!name) return;
    try {
      const res = await api.createSeason({ name });
      if (res.seasons) setSeasons(res.seasons);
      setUploadModelSeason(name);
      setNewSeasonInput('');
      setShowNewSeasonModal(false);
      setModelMessage(`✓ New season "${name}"created successfully.`);
      setTimeout(() => setModelMessage(''), 5000);
    } catch (err: any) {
      alert('Could not create season: '+ err.message);
    }
  }

  async function handleRenameCategory(oldCat: string, newCat: string) {
    const trimmedNew = newCat.trim();
    if (!trimmedNew || trimmedNew === oldCat) {
      setRenamingCategory(null);
      return;
    }
    setRenamingBusy(true);
    try {
      await api.renameAdminModelCategory({ oldCategory: oldCat, newCategory: trimmedNew });
      const freshModels = await api.models(true);
      updateCategoriesAndCache(freshModels.categories);
      if (uploadModelCat === oldCat) {
        setUploadModelCat(trimmedNew);
      }
      setRenamingCategory(null);
      setModelMessage(`✓ Successfully renamed category "${oldCat}"to "${trimmedNew}".`);
      setTimeout(() => setModelMessage(''), 5000);
    } catch (err: any) {
      alert(`Could not rename category: ${err.message || err}`);
    } finally {
      setRenamingBusy(false);
    }
  }

  async function handleDeleteModel(modelId: string) {
    if (!window.confirm(`Are you sure you want to delete model "${modelId}"from the Studio Library?`)) {
      return;
    }
    setDeletingModelId(modelId);

    // Optimistically update categories immediately for instantaneous UI response
    setCategories((prev) => {
      const next = prev
        .map((cat) => ({
          ...cat,
          items: cat.items.filter((item) => item.id !== modelId),
        }))
        .filter((cat) => cat.items.length > 0);
      try {
        localStorage.setItem('cached_studio_models', JSON.stringify(next));
      } catch { }
      return next;
    });

    try {
      await api.deleteAdminModel(modelId);
      const freshModels = await api.models().catch(() => null);
      if (freshModels?.categories) {
        const cleanCats = freshModels.categories
          .map((cat) => ({
            ...cat,
            items: cat.items.filter((item) => item.id !== modelId),
          }))
          .filter((cat) => cat.items.length > 0);
        updateCategoriesAndCache(cleanCats);
      }
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/fetch|network|load failed|abort/i.test(msg)) {
        console.warn('[admin] Model delete network blip (model was deleted):', modelId);
        // Silently re-sync with server, filtering out the deleted modelId
        api.models().then((fresh) => {
          if (fresh?.categories) {
            const cleanCats = fresh.categories
              .map((cat) => ({
                ...cat,
                items: cat.items.filter((item) => item.id !== modelId),
              }))
              .filter((cat) => cat.items.length > 0);
            updateCategoriesAndCache(cleanCats);
          }
        }).catch(() => { });
      } else {
        alert(`Could not delete model: ${msg}`);
      }
    } finally {
      setDeletingModelId(null);
    }
  }

  async function handleDeleteModelCategory(category: string) {
    if (!window.confirm(`Delete the entire "${category}" model library category and all its poses? This cannot be undone.`)) {
      return;
    }
    setDeletingCategoryName(category);
    try {
      const res = await api.adminDeleteModelCategory(category);
      setCategories((prev) => {
        const next = prev.filter((c) => c.category !== category);
        try {
          localStorage.setItem('cached_studio_models', JSON.stringify(next));
        } catch { }
        return next;
      });
      setModelMessage(`Deleted library "${category}" (${res?.deletedCount ?? 0} models removed).`);
    } catch (err: any) {
      alert(err?.message || `Failed to delete category "${category}".`);
    } finally {
      setDeletingCategoryName(null);
    }
  }

  async function handleMoveModel(modelId: string, targetCategory: string) {
    if (!targetCategory || movingModelId) return;
    setMovingModelId(modelId);
    try {
      await api.moveAdminModel({ id: modelId, targetCategory });
      const freshModels = await api.models(true);
      updateCategoriesAndCache(freshModels.categories);
    } catch (err: any) {
      alert(`Could not move model: ${err.message || err}`);
    } finally {
      setMovingModelId(null);
      setDraggedModel(null);
      setDragOverCat(null);
    }
  }

  /* Problem Logs Handlers */
  function copyProblemForAi(log: SystemLog) {
    const text = `
=== PIXELJADU AI STUDIO TECHNICAL PROBLEM REPORT ===
Problem ID: ${log.id}
Time: ${log.isoTime} (${new Date(log.timestamp).toLocaleString()})
Module: [${log.module}]
Severity: ${log.severity.toUpperCase()}
User Email: ${log.userEmail}
Title: ${log.title}
Message: ${log.message}
Details:
${log.details || 'None'}
Stack Trace:
${log.stack || 'None'}
======================================================
`;
    navigator.clipboard.writeText(text.trim());
    setCopiedProblemId(log.id);
    setTimeout(() => setCopiedProblemId(null), 3000);
  }

  async function handleToggleResolveProblem(id: string) {
    try {
      setSystemLogs((prev) =>
        prev.map((l) => (l.id === id ? { ...l, resolved: !l.resolved } : l))
      );
      setUnresolvedProblemsCount((prev) => Math.max(0, prev - 1));
      await api.toggleResolveLog(id);
      await loadSystemLogs();
    } catch (err: any) {
      alert('Could not update log status: '+ err.message);
    }
  }

  async function handleDeleteProblem(id: string) {
    try {
      await api.deleteSystemLog(id);
      await loadSystemLogs();
    } catch (err: any) {
      alert('Could not delete log: '+ err.message);
    }
  }

  async function handleClearAllProblems() {
    if (!window.confirm('Are you sure you want to clear all technical problem logs?')) return;
    try {
      await api.clearSystemLogs();
      await loadSystemLogs();
    } catch (err: any) {
      alert('Could not clear logs: '+ err.message);
    }
  }

  async function handleSendReply() {
    if (!selectedRequest) return;
    setReplySaving(true);
    try {
      await api.updateAdminCustomRequest(selectedRequest.id, {
        status: replyStatus,
        adminReply: replyMessage,
        deliveredImageUrl: replyImageUrl,
        deliveredFile: replyAttachment?.dataUrl,
        deliveredFileName: replyAttachment?.name,
        deliveredFileType: replyAttachment?.type,
        deliveredFileSize: replyAttachment?.size,
      });
      setSelectedRequest(null);
      setReplyMessage('');
      setReplyImageUrl('');
      setReplyAttachment(null);
      await loadCustomRequests();
      setStatus('Reply and delivery updated successfully.');
      setTimeout(() => setStatus(''), 4000);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update request');
    } finally {
      setReplySaving(false);
    }
  }

  async function handleDownloadOrderZip(req: CustomRequest) {
    setDownloadingZipId(req.id);
    try {
      const token = getToken();
      const res = await fetch(`/api/admin/custom-requests/${encodeURIComponent(req.id)}/download-zip`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        throw new Error(`Download failed with status ${res.status}`);
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `custom-order-${req.id}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(`Could not download order package: ${err.message || String(err)}`);
    } finally {
      setDownloadingZipId(null);
    }
  }

  async function handleOpenReceivedTab() {
    setAdminRequestsTab('receive');
    const hasUnread = customRequests.some((r) => r.readByAdmin === false);
    if (hasUnread) {
      try {
        await api.markAdminRequestsRead();
        setCustomRequests((prev) => prev.map((r) => ({ ...r, readByAdmin: true })));
      } catch (err) {
        console.warn('Error marking requests read by admin:', err);
      }
    }
  }

  async function addFilesToDispatch(files: FileList | File[] | null, forceType?: 'photo' | 'video' | 'zip' | 'folder') {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);

    const processed = await Promise.all(
      fileArr.map(async (file) => {
        const isImg = file.type.startsWith('image/');
        const isVid = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(file.name);
        const isZip = file.type.includes('zip') || file.type.includes('compressed') || /\.(zip|rar|tar\.gz)$/i.test(file.name);
        const detectedType: 'photo' | 'video' | 'zip' | 'folder' =
          forceType || (isVid ? 'video' : isZip ? 'zip' : isImg ? 'photo' : 'folder');

        if (isImg) {
          const comp = await compressImageForUpload(file);
          return {
            dataUrl: comp.dataUrl,
            name: comp.name,
            size: comp.size,
            type: detectedType,
            mimeType: comp.mimeType,
            preview: comp.dataUrl,
          };
        } else {
          // Video, ZIP, or document: read as base64 data URL
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
            reader.readAsDataURL(file);
          });
          return {
            dataUrl,
            name: file.name,
            size: file.size,
            type: detectedType,
            mimeType: file.type || (isVid ? 'video/mp4' : isZip ? 'application/zip' : 'application/octet-stream'),
            preview: isVid ? dataUrl : undefined,
          };
        }
      })
    );

    setDispatchAssets((prev) => [...prev, ...processed]);
    if (!dispatchTitle.trim()) {
      if (processed.length === 1) {
        setDispatchTitle(processed[0].name.replace(/\.[^/.]+$/, ''));
      } else {
        setDispatchTitle(`${processed.length} Production Assets Collection`);
      }
    }
  }

  async function handleDispatchFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    await addFilesToDispatch(files, dispatchType === 'text' ? undefined : dispatchType);
  }

  async function handleSendDispatch() {
    if (!dispatchRecipientId) {
      setDispatchError('Please select a recipient user account.');
      return;
    }
    const targetUser = usersList.find((u) => u.id === dispatchRecipientId || (u as any)._id === dispatchRecipientId);
    if (!targetUser) {
      setDispatchError('Selected user account was not found.');
      return;
    }

    const allAssetsToSend = [...dispatchAssets];
    if (dispatchFiles.length > 0) {
      dispatchFiles.forEach((f) => {
        if (!allAssetsToSend.some((a) => a.name === f.name && a.size === f.size)) {
          allAssetsToSend.push({ ...f, type: 'photo', mimeType: 'image/jpeg' });
        }
      });
    }
    if (dispatchFile) {
      if (!allAssetsToSend.some((a) => a.name === dispatchFile.name && a.size === dispatchFile.size)) {
        allAssetsToSend.push({ ...dispatchFile, type: dispatchType === 'text' ? 'photo' : dispatchType, mimeType: dispatchFile.type });
      }
    }

    if (allAssetsToSend.length === 0 && !dispatchFileUrl.trim() && dispatchType !== 'text') {
      setDispatchError('Please attach at least one photo, video, ZIP file, or folder.');
      return;
    }

    setDispatchSending(true);
    setDispatchError('');
    setDispatchSuccess('');
    try {
      const photoAssets = allAssetsToSend.filter((a) => a.type === 'photo');
      const mediaUrls = photoAssets.map((f) => f.dataUrl);

      const effectiveType = allAssetsToSend.length > 1 ? 'package' : (allAssetsToSend[0]?.type || dispatchType);

      const payload: any = {
        recipientUserId: targetUser.id || (targetUser as any)._id,
        recipientEmail: targetUser.email,
        recipientName: targetUser.name || targetUser.email,
        type: effectiveType,
        title: dispatchTitle.trim() || `${allAssetsToSend.length > 0 ? allAssetsToSend.length + 'Item ' : ''}Studio Delivery`,
        textMessage: dispatchMessage.trim() || undefined,
        assets: allAssetsToSend,
        mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        file: allAssetsToSend[0]?.dataUrl || dispatchFileUrl.trim() || undefined,
        fileName: allAssetsToSend[0]?.name || dispatchTitle.trim() || undefined,
        fileSize: allAssetsToSend[0]?.size,
        fileType: allAssetsToSend[0]?.type,
      };

      if (dispatchFileUrl.trim() && allAssetsToSend.length === 0) {
        payload.file = dispatchFileUrl.trim();
        payload.fileName = dispatchTitle.trim() || 'asset';
      }

      const res = await api.createAdminDelivery(payload);
      setDispatchSuccess(`Successfully dispatched ${allAssetsToSend.length > 0 ? allAssetsToSend.length + 'asset(s)' : 'delivery'} to ${targetUser.email}! Notification sent to client.`);
      setDispatchTitle('');
      setDispatchMessage('');
      setDispatchFile(null);
      setDispatchFiles([]);
      setDispatchAssets([]);
      setDispatchFileUrl('');
      if (dispatchFileInputRef.current) dispatchFileInputRef.current.value = '';
      if (dispatchPhotoInputRef.current) dispatchPhotoInputRef.current.value = '';
      if (dispatchVideoInputRef.current) dispatchVideoInputRef.current.value = '';
      if (dispatchZipInputRef.current) dispatchZipInputRef.current.value = '';
      if (dispatchFolderInputRef.current) dispatchFolderInputRef.current.value = '';
      setAdminDeliveries((prev) => [res, ...prev]);
      setTimeout(() => setDispatchSuccess(''), 5000);
    } catch (err: any) {
      setDispatchError(err.message || 'Failed to dispatch delivery.');
    } finally {
      setDispatchSending(false);
    }
  }

  async function handleDeleteDelivery(id: string) {
    if (!window.confirm('Move this sent delivery record to the recycle bin?')) return;
    try {
      await api.deleteAdminDelivery(id);
      setAdminDeliveries((prev) => prev.filter((d) => d.id !== id));
      void loadBin();
    } catch (err: any) {
      alert(err.message || 'Failed to move delivery to bin.');
    }
  }

  async function handleDeleteAdminRequest(id: string) {
    if (!window.confirm('Move this custom request to the recycle bin?')) return;
    try {
      await api.deleteAdminCustomRequest(id);
      setCustomRequests((prev) => prev.filter((r) => r.id !== id));
      void loadBin();
    } catch (e: any) {
      alert(e.message || 'Failed to move request to bin.');
    }
  }

  async function loadBin() {
    setBinLoading(true);
    try {
      const res = await api.getAdminBin();
      setBinRequests(res.requests || []);
      setBinDeliveries(res.deliveries || []);
      setBinGenerations(res.generations || []);
      setBinUploads(res.uploads || []);
      setBinCount(res.total || 0);
    } catch (e) {
      console.warn('Failed to load admin bin:', e);
    } finally {
      setBinLoading(false);
    }
  }

  async function handleRestoreItem(type: 'request' | 'delivery' | 'generation' | 'upload', id: string) {
    try {
      await api.restoreBinItem(type, id);
      await loadBin();
      if (type === 'request') await loadCustomRequests();
      if (type === 'delivery') await loadAdminDeliveries();
      if (type === 'generation') await loadGenerations();
    } catch (e: any) {
      alert(e.message || 'Restore failed');
    }
  }

  async function handlePermanentlyDeleteItem(type: 'request' | 'delivery' | 'generation' | 'upload', id: string) {
    if (!window.confirm('Permanently delete this item? This action is irreversible.')) return;
    try {
      await api.permanentlyDeleteBinItem(type, id);
      await loadBin();
    } catch (e: any) {
      alert(e.message || 'Permanent delete failed');
    }
  }

  async function loadStorageStats() {
    setStorageStatsLoading(true);
    try {
      const res = await api.adminStorageStats();
      setStorageStats(res);
    } catch (e) {
      console.warn('Failed to load storage stats:', e);
    } finally {
      setStorageStatsLoading(false);
    }
  }

  async function loadStorageUploads() {
    setStorageUploadsLoading(true);
    try {
      const res = await api.adminStorageUploads();
      setStorageUploads(res.items || []);
    } catch (e) {
      console.warn('Failed to load storage uploads:', e);
    } finally {
      setStorageUploadsLoading(false);
    }
  }

  async function handleStorageBinBatchRestore(selectedKeys: string[]) {
    if (selectedKeys.length === 0) return;
    const items = selectedKeys.map((k) => {
      const idx = k.indexOf(':');
      return {
        type: k.slice(0, idx) as 'request' | 'delivery' | 'generation' | 'upload',
        id: k.slice(idx + 1),
      };
    });
    setStorageBusy(true);
    try {
      for (let i = 0; i < items.length; i += 15) {
        await api.adminBinBatchRestore(items.slice(i, i + 15));
      }
      setStorageBinSelected([]);
      await Promise.allSettled([loadBin(), loadStorageStats(), loadGenerations(true)]);
    } catch (e: any) {
      alert(e?.message || 'Batch restore failed');
    } finally {
      setStorageBusy(false);
    }
  }

  async function handleStorageBinBatchDelete(selectedKeys: string[]) {
    if (selectedKeys.length === 0) return;
    if (!window.confirm(`Permanently delete ${selectedKeys.length} item(s) from the Recycle Bin? This cannot be undone.`)) return;
    const items = selectedKeys.map((k) => {
      const idx = k.indexOf(':');
      return {
        type: k.slice(0, idx) as 'request' | 'delivery' | 'generation' | 'upload',
        id: k.slice(idx + 1),
      };
    });
    setStorageBusy(true);
    try {
      for (let i = 0; i < items.length; i += 15) {
        await api.adminBinBatchDelete(items.slice(i, i + 15));
      }
      setStorageBinSelected([]);
      await Promise.allSettled([loadBin(), loadStorageStats()]);
    } catch (e: any) {
      alert(e?.message || 'Batch permanent delete failed');
    } finally {
      setStorageBusy(false);
    }
  }

  async function handleStorageUploadsBatchDelete(ids: string[], permanent: boolean) {
    if (ids.length === 0) return;
    const msg = permanent
      ? `COMPLETELY delete ${ids.length} uploaded image(s) (including remote media)? This cannot be undone.`
      : `Move ${ids.length} uploaded image(s) to Recycle Bin?`;
    if (!window.confirm(msg)) return;
    setStorageBusy(true);
    try {
      for (let i = 0; i < ids.length; i += 15) {
        await api.adminUploadsBatchDelete(ids.slice(i, i + 15), permanent);
      }
      setStorageUploadsSelected([]);
      await Promise.allSettled([loadStorageUploads(), loadBin(), loadStorageStats()]);
    } catch (e: any) {
      alert(e?.message || 'Batch delete failed');
    } finally {
      setStorageBusy(false);
    }
  }

  async function handleBulkImportReady(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const targetEmail = readyImportEmail.trim();
    if (!targetEmail) {
      alert('Please enter a target user email (e.g. order@shivnaresh.com).');
      return;
    }
    setReadyImportBusy(true);
    setReadyImportStatus('Preparing files…');
    try {
      const files = Array.from(fileList);
      const imageEntries: Array<{ name: string; file: File }> = [];
      for (const f of files) {
        if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') {
          setReadyImportStatus(`Extracting ${f.name}…`);
          const { default: JSZip } = await import('jszip');
          const zip = await JSZip.loadAsync(f);
          const zipEntries = Object.values(zip.files).filter(
            (entry) => !entry.dir && !entry.name.startsWith('__MACOSX/') && /\.(png|jpe?g|webp|gif|bmp)$/i.test(entry.name)
          );
          zipEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
          for (const entry of zipEntries) {
            const blob = await entry.async('blob');
            const cleanName = entry.name.split('/').pop() || entry.name;
            const ext = cleanName.split('.').pop()?.toLowerCase() || 'jpg';
            const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
            imageEntries.push({ name: cleanName, file: new File([blob], cleanName, { type: mime }) });
          }
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)) {
          imageEntries.push({ name: f.name, file: f });
        }
      }

      if (imageEntries.length === 0) {
        setReadyImportStatus('No valid images found in selection.');
        return;
      }

      imageEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      const total = imageEntries.length;
      let insertedTotal = 0;
      let failedTotal = 0;

      for (let i = 0; i < total; i += 15) {
        const chunk = imageEntries.slice(i, i + 15);
        setReadyImportStatus(`Uploading batch ${Math.floor(i / 15) + 1} of ${Math.ceil(total / 15)} (${i + 1}-${Math.min(i + 15, total)} / ${total})…`);
        const items = await Promise.all(
          chunk.map(async (entry, idx) => {
            const compressed = await compressImageForUpload(entry.file, { maxDim: 1600, quality: 0.88 });
            return {
              name: entry.name,
              dataUrl: compressed.dataUrl,
              orderIndex: i + idx,
            };
          })
        );
        const res = await api.adminImportReadyBatch({ userEmail: targetEmail, items });
        insertedTotal += res?.inserted ?? items.length;
        failedTotal += res?.failed ?? 0;
      }

      setReadyImportStatus(`Done: ${insertedTotal} uploaded to Ready to Use for ${targetEmail}${failedTotal > 0 ? ` (${failedTotal} failed)` : ''}.`);
      await Promise.allSettled([loadGenerations(true), loadStorageStats()]);
    } catch (e: any) {
      setReadyImportStatus(`Error: ${e?.message || 'Bulk upload failed'}`);
    } finally {
      setReadyImportBusy(false);
      if (readyImportInputRef.current) readyImportInputRef.current.value = '';
    }
  }

  async function handleEmptyBin() {
    if (!window.confirm('Are you sure you want to permanently delete all items in the recycle bin?')) return;
    try {
      await api.emptyAdminBin();
      await loadBin();
    } catch (e: any) {
      alert(e.message || 'Empty bin failed');
    }
  }

  async function handleDeleteUser(userId: string, email: string) {
    if (!window.confirm(`Are you sure you want to PERMANENTLY delete user ${email}? This action cannot be undone.`)) {
      return;
    }
    try {
      await api.deleteUser(userId);
      await loadUsers();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to delete user');
    }
  }

  async function saveDeveloperProfile() {
    setSavingProfile(true);
    try {
      await api.updateDeveloperProfile(devProfile);
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 3000);
    } catch (err: any) {
      alert(err.message || 'Failed to save developer profile');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleSaveUserRow(user: AdminUser) {
    const edits = userRowEdits[user.id] || {};
    const chosenTier = edits.tier !== undefined ? edits.tier : (user.tier || 'free');
    const isPaid = ['ondemand', 'pro', 'ultra'].includes(chosenTier);
    const isUltra = chosenTier === 'ultra';
    const defaultFeatures = {
      hd2k: Boolean(user.features?.hd2k),
      fivePose: Boolean(user.features?.fivePose || isPaid),
      video: Boolean(user.features?.video || isPaid),
      customRequests: Boolean(user.features?.customRequests || isUltra),
    };
    const payload = {
      tier: chosenTier,
      credits: edits.credits !== undefined ? edits.credits : user.credits,
      maxVideos: edits.maxVideos !== undefined ? edits.maxVideos : (user.maxVideos ?? (chosenTier === 'ultra' ? 30 : chosenTier === 'pro' ? 15 : chosenTier === 'ondemand' ? 10 : 3)),
      maxModels: edits.maxModels !== undefined ? edits.maxModels : (user.maxModels ?? (chosenTier === 'ultra' ? 100 : chosenTier === 'pro' ? 50 : chosenTier === 'ondemand' ? 25 : 5)),
      creditsLocked: edits.creditsLocked !== undefined ? edits.creditsLocked : Boolean(user.creditsLocked),
      ...(edits.creditOwnerId !== undefined ? { creditOwnerId: edits.creditOwnerId } : {}),
      allowedTabs: edits.allowedTabs !== undefined ? edits.allowedTabs : (Array.isArray(user.allowedTabs) ? user.allowedTabs : ['studio', 'color-swap', 'my-sets', 'description', 'custom-requests', 'deliveries', 'video', 'compare']),
      features: edits.features !== undefined ? {
        ...edits.features,
        customRequests: Boolean(edits.features.customRequests !== undefined ? edits.features.customRequests : isUltra),
        hd2k: Boolean(edits.features.hd2k),
        fivePose: Boolean(edits.features.fivePose || isPaid),
        video: Boolean(edits.features.video || isPaid),
      } : defaultFeatures,
    };
    setUserRowEdits((prev) => ({
      ...prev,
      [user.id]: { ...(prev[user.id] || {}), saving: true, saved: false },
    }));
    try {
      await api.adminSaveUser(user.id, payload);
      setUserRowEdits((prev) => ({
        ...prev,
        [user.id]: { ...(prev[user.id] || {}), saving: false, saved: true },
      }));
      await loadUsers();
      setTimeout(() => {
        setUserRowEdits((prev) => ({
          ...prev,
          [user.id]: { ...(prev[user.id] || {}), saved: false },
        }));
      }, 3000);
    } catch (err: any) {
      alert(err.message || 'Failed to save user limits');
      setUserRowEdits((prev) => ({
        ...prev,
        [user.id]: { ...(prev[user.id] || {}), saving: false },
      }));
    }
  }

  const modelCount = categories.reduce((n, c) => n + c.items.length, 0);

  const pill = (ok: boolean, good: string, bad: string) => (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] ${ok
        ? 'bg-[#133827] text-[#6EE7B7] border border-[#34D399]/50'
        : 'bg-[#3B181B] text-[#FCA5A5] border border-[#F87171]/50'
        }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-[#34D399]' : 'bg-[#F87171]'}`} />
      {ok ? good : bad}
    </span>
  );

  const isLight = theme === 'light';

  const cardClass = isLight
    ? 'rounded-2xl border border-gray-200 bg-white p-6 shadow-sm text-gray-900'
    : 'edge-light rounded-2xl border border-[var(--line-1)] bg-[var(--ink-1)] p-6 text-[var(--text-hi)] backdrop-blur-md';

  const inputClass = isLight
    ? 'mt-2 w-full rounded-xl border border-[#C9A468]/35 bg-[#1E3028] px-3.5 py-2.5 text-xs text-slate-900 placeholder:text-slate-600 focus:border-slate-800 focus:outline-none transition-colors'
    : 'mt-2 w-full rounded-xl border border-white/10 bg-black/60 px-3.5 py-2.5 text-xs text-white placeholder:text-white/25 focus:border-white/40 focus:outline-none transition-colors';

  const filteredRequests = customRequests.filter((r) => {
    if (requestFilter === 'all') return true;
    return r.status === requestFilter;
  });

  const filteredUsers = usersList.filter((u) => {
    if (!userSearch.trim()) return true;
    const q = userSearch.toLowerCase();
    return u.email.toLowerCase().includes(q) || (u.name && u.name.toLowerCase().includes(q));
  });

  const unreadClientRequestsCount = customRequests.filter((r) => r.readByAdmin === false).length;
  const pendingRequestsCount = customRequests.filter((r) => r.status === 'queued' || r.status === 'in_progress').length;
  const deliveredRequestsCount = customRequests.filter((r) => r.status === 'delivered').length;

  /* Shell Layout */
  const shell = (children: React.ReactNode) => (
    <div
      className={`min-h-screen font-sans antialiased ${isLight ? 'bg-[#756357] text-[#F5F2EC] selection:bg-[#e5373f] selection:text-white' : 'bg-[var(--ink-0)] text-[var(--text-hi)] selection:bg-[#e5373f] selection:text-white'
        }`}
    >
      {/* Top Enterprise Header */}
      <header
        className={`sticky top-0 z-40 border-b backdrop-blur-xl transition-colors ${isLight ? 'border-[#C9A468]/35 bg-[#756357] shadow-sm' : 'edge-light border-[var(--line-1)] bg-[var(--ink-0)]/90'
          }`}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-3.5 py-3 sm:px-6 sm:py-3.5">
          <div className="flex items-center gap-3 shrink-0">
            <a href="/"className="flex items-center gap-2.5 text-xs font-semibold tracking-[0.2em]">
              <img
                src="/pixeljadu-logo.png"
                alt="PixelJadu"
                className="h-8 w-8 object-contain rounded-lg bg-white p-0.5"
              />
              <span className={isLight ? 'text-gray-900 font-bold' : 'text-white'}>PIXELJADU</span>
            </a>
            <span className="hidden sm:inline-block rounded-md border border-[#e5373f]/40 bg-[#e5373f]/10 px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.2em] text-[#e5373f]">
              ATELIER ENTERPRISE ADMIN
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-4 text-xs">
            {/* Light / Dark Mode Toggle */}
            <ThemeToggle theme={theme} toggleTheme={toggleTheme} />

            <a
              href="/design"
              className={`hidden sm:inline-flex items-center gap-1.5 transition-colors ${isLight ? 'text-gray-600 hover:text-gray-900' : 'text-white/60 hover:text-white'
                }`}
            >
              Studio &rarr;
            </a>

            <div className={`h-4 w-px hidden sm:block ${isLight ? 'bg-[#2563EB] text-white' : 'bg-white/10'}`} />

            <span className={`text-[11px] truncate max-w-[180px] ${isLight ? 'text-gray-500' : 'text-white/40'}`}>
              {me?.email}
            </span>

            {/* Live Fashn.ai Credit Badge */}
            {access?.admin && (
              <div className={`hidden sm:flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${isLight ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}>
                <span>Fashn.ai: {fashnCredits?.configured === false ? 'Key Not Set' : (fashnCredits?.total ?? '—')} credits</span>
                <button
                  type="button"
                  onClick={() => void loadFashnCredits()}
                  disabled={fashnCreditsLoading}
                  title="Refresh Fashn.ai balance"
                  className="ml-1 opacity-60 hover:opacity-100 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5373f] rounded"
                >
                  <RefreshCw className={`h-3 w-3 ${fashnCreditsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            )}

            {/* Global Manual Refresh Button */}
            {access?.admin && (
              <button
                type="button"
                onClick={() => {
                  void Promise.allSettled([
                    loadFashnCredits(false),
                    loadUsers(false),
                    loadGenerations(false),
                    loadSystemLogs(),
                  ]);
                }}
                disabled={fashnCreditsLoading || usersLoading || generationsLoading}
                title="Refresh Live Admin Data & Fashn Credits"
                className={`key-press hidden sm:inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${isLight
                  ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'
                  : 'border-[var(--line-2)] bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                  }`}
              >
                <RefreshCw className={`h-3 w-3 ${fashnCreditsLoading || usersLoading || generationsLoading ? 'animate-spin' : ''}`} />
                <span>↻ Refresh Live</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setToken('');
                window.location.replace('/login?next=%2Fadmin');
              }}
              className={`key-press inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider transition-all duration-200 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${isLight
                ? 'border-red-200 bg-red-50/70 text-red-700 hover:border-red-400 hover:bg-red-100 hover:text-red-900'
                : 'border-red-500/30 bg-red-500/10 text-red-400 hover:border-red-500/60 hover:bg-red-500/20 hover:text-red-300'
                }`}
              title="Sign out of Admin Session"
            >
              <svg className="h-3.5 w-3.5"viewBox="0 0 24 24"fill="none"stroke="currentColor"strokeWidth="2"strokeLinecap="round"strokeLinejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21"y1="12"x2="9"y2="12" />
              </svg>
              <span>Sign out</span>
            </button>
          </div>
        </div>

        {/* Executive Sub-Navigation Bar */}
        {access?.admin && (
          <div className={`border-t transition-colors ${isLight ? 'border-[#C9A468]/35 bg-[#0793d2]' : 'border-white/5 bg-black/40'}`}>
            <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-6 py-2 no-scrollbar">
              {[
                { id: 'overview', label: 'Metrics', icon: BarChart3 },
                {
                  id: 'user-sets',
                  label: 'User Sets & Renders',
                  icon: Package,
                  count: adminUploadSetsList.length,
                },
                {
                  id: 'photoshoots',
                  label: 'Photoshoots & Quotas',
                  icon: Camera,
                  badge: usersList.filter((u) => u.photoshootOffer?.status === 'queried').length || undefined,
                },
                { id: 'users', label: 'Users & Credits', icon: Users, count: usersList.length },
                {
                  id: 'gateway',
                  label: 'Payments & UPI',
                  icon: CreditCard,
                  count: gatewayOrders.length,
                  badge: gatewayStats.reviewCount > 0 ? gatewayStats.reviewCount : undefined,
                },
                {
                  id: 'generations',
                  label: 'Generations',
                  icon: Film,
                  count: generationsList.length,
                  badge: generationsProcessingCount > 0 ? generationsProcessingCount : undefined,
                },
                { id: 'models', label: 'Model Library', icon: Layers, count: modelCount },
                {
                  id: 'storage',
                  label: 'Storage',
                  icon: HardDrive,
                  badge: binCount > 0 ? binCount : undefined,
                },
                { id: 'features', label: 'Feature Control', icon: SlidersHorizontal },
                { id: 'live-help', label: 'Live Help', icon: Users },
                { id: 'cursor', label: 'Cursor Settings', icon: Sparkles },
                {
                  id: 'problems',
                  label: 'Diagnostics',
                  icon: AlertTriangle,
                  badge: unresolvedProblemsCount > 0 ? unresolvedProblemsCount : undefined,
                  count: systemLogs.length,
                },
                { id: 'settings', label: 'System Config', icon: Settings },
              ].map((tab) => {
                const IconComponent = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id as typeof activeTab)}
                    className={`key-press flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${isActive
                      ? isLight
                        ? 'bg-[#C9A468] text-[#1A1408] font-bold shadow-sm ring-1 ring-[#C9A468]/60'
                        : 'bg-[var(--accent)] text-[var(--accent-ink)] shadow-sm ring-1 ring-[var(--accent-hi)]/40'
                      : isLight
                        ? 'text-slate-800 hover:bg-[#1E3028] hover:text-slate-900'
                        : 'text-[var(--text-mid)] hover:bg-[var(--ink-2)] hover:text-[var(--text-hi)]'
                      }`}
                  >
                    <IconComponent className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && (
                      <span className="rounded-full bg-[#e5373f] px-2 py-0.5 text-[9px] font-bold text-white">
                        {tab.badge}
                      </span>
                    )}
                    {tab.count !== undefined && tab.count > 0 && tab.badge === undefined && (
                      <span className={`rounded-full px-1.5 py-0.2 text-[9px] ${isLight ? 'bg-[#2563EB] text-white font-bold' : 'bg-white/10 text-white/60'}`}>
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Global Technical Problem Alert Notification */}
        {access?.admin && unresolvedProblemsCount > 0 && showProblemAlertBanner && (
          <div className="bg-[#e5373f] text-white px-6 py-2.5 shadow-md flex items-center justify-between animate-in slide-in-from-top-2 duration-300">
            <div className="flex items-center gap-3">
              <span className="p-1 rounded-lg bg-black/25 flex items-center justify-center">
                <ShieldAlert size={16} className="text-white animate-bounce" />
              </span>
              <p className="text-xs font-medium">
                <strong className="font-bold">Attention Admin:</strong> {unresolvedProblemsCount} unresolved technical{' '}
                {unresolvedProblemsCount === 1 ? 'problem' : 'problems'} detected across API/render operations.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('problems')}
                className="ml-2 rounded-full bg-white/20 hover:bg-white/30 px-3 py-1 text-[11px] font-bold uppercase tracking-wider backdrop-blur-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Inspect Problem Logs &rarr;
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowProblemAlertBanner(false)}
              className="p-1 text-white/70 hover:text-white rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              title="Dismiss banner"
            >
              <X size={16} />
            </button>
          </div>
        )}
      </header>

      {/* Main Container */}
      <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>

      {/* Image Lightbox Modal */}
      {lightboxImg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-md cursor-pointer"
          onClick={() => setLightboxImg(null)}
        >
          <div className="relative max-h-[90vh] max-w-[90vw]">
            <img
              src={resolveImageUrl(lightboxImg)}
              alt="Preview"
              className="max-h-[85vh] w-auto rounded-2xl shadow-2xl object-contain"
              onError={(e) => {
                const el = e.currentTarget;
                const resolved = resolveImageUrl(lightboxImg);
                if (!el.dataset.proxied && resolved.startsWith('http')) {
                  el.dataset.proxied = '1';
                  el.src = getProxiedImageUrl(resolved);
                }
              }}
            />
            <p className="mt-3 text-center text-xs text-white/50">Click anywhere to close</p>
          </div>
        </div>
      )}
    </div>
  );

  /* ---------------------------------------------------- ACCESS GATE STATES */
  if (!access) {
    return shell(<p className="py-20 text-center text-sm text-gray-500">{status || 'Authorizing terminal…'}</p>);
  }

  if (!access.admin) {
    const isPrimaryEmail = Boolean(access.isPrimaryAdmin);

    return shell(
      <div className="mx-auto max-w-md py-12 text-center">
        <div className="w-16 h-16 rounded-2xl bg-[#e5373f]/10 border border-[#e5373f]/20 text-[#e5373f] flex items-center justify-center mx-auto mb-4 shadow-sm">
          <ShieldAlert className="h-8 w-8" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Enterprise admin portal</h1>
        <p className="mt-2 text-xs opacity-60 max-w-sm mx-auto">
          Two-factor authentication is required. Restricted exclusively to the <span className="text-[#ff9aa0] font-semibold">designated administrator account</span>.
        </p>

        {!isPrimaryEmail && (
          <div className={`${cardClass} mt-6 text-left`}>
            <div className="flex items-center gap-2 text-[#ff5252] mb-2 font-semibold text-xs uppercase tracking-wider">
              <Lock className="h-3.5 w-3.5" />
              <span>Access restricted</span>
            </div>
            <p className="text-xs leading-relaxed opacity-70">
              You are currently signed in as <strong className="text-white">{me?.email || 'Guest'}</strong>. This account does not possess administrator credentials.
            </p>
            {/* Live Fashn.ai Credit Badge */}
            {access?.admin && (
              <div className={`hidden sm:flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${isLight ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}>
                <span>Fashn.ai: {fashnCredits?.configured === false ? 'Key Not Set' : (fashnCredits?.total ?? '—')} credits</span>
                <button
                  type="button"
                  onClick={() => void loadFashnCredits()}
                  disabled={fashnCreditsLoading}
                  title="Refresh Fashn.ai balance"
                  className="ml-1 opacity-60 hover:opacity-100 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5373f] rounded"
                >
                  <RefreshCw className={`h-3 w-3 ${fashnCreditsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            )}

            {/* Global Manual Refresh Button */}
            {access?.admin && (
              <button
                type="button"
                onClick={() => {
                  void Promise.allSettled([
                    loadFashnCredits(false),
                    loadUsers(false),
                    loadGenerations(false),
                    loadSystemLogs(),
                  ]);
                }}
                disabled={fashnCreditsLoading || usersLoading || generationsLoading}
                title="Refresh Live Admin Data & Fashn Credits"
                className={`key-press hidden sm:inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${isLight
                  ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'
                  : 'border-[var(--line-2)] bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                  }`}
              >
                <RefreshCw className={`h-3 w-3 ${fashnCreditsLoading || usersLoading || generationsLoading ? 'animate-spin' : ''}`} />
                <span>↻ Refresh Live</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setToken('');
                window.location.replace('/login?next=%2Fadmin');
              }}
              className="mt-5 w-full rounded-full bg-[#e5373f] py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-md hover:bg-[#d42d35] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Sign In with Admin Account &rarr;
            </button>
          </div>
        )}

        {isPrimaryEmail && (
          <div className={`${cardClass} mt-6 text-left shadow-2xl`}>
            {admin2FaStep === 'password' ? (
              <div className="space-y-4">
                <div className="border-b border-white/10 pb-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#e5373f]">
                    Two-Factor Authorization &middot; Primary Admin
                  </span>
                  <p className="text-xs opacity-50 mt-0.5">Authorize access using a 6-digit OTP code or administrator password.</p>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">Admin Account</label>
                  <input
                    type="email"
                    disabled
                    value={me?.email || access.email || ''}
                    className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs text-white/70"
                  />
                </div>

                {/* Direct 1-Click Send OTP to Email */}
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-center">
                  <p className="text-xs font-semibold text-emerald-300">Fast 2FA Access</p>
                  <p className="text-[11px] text-emerald-200/80 mt-1 mb-2.5">
                    Click below to receive a 6-digit verification code directly to your email inbox.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSendAdminOtp()}
                    disabled={admin2FaBusy}
                    className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2.5 text-xs font-semibold text-white shadow-sm transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    {admin2FaBusy ? 'Dispatching 2FA Code…' : 'Send 2FA Code to Admin Email'}
                  </button>
                </div>

                <div className="relative flex items-center justify-center my-3">
                  <span className="h-px w-full bg-white/10" />
                  <span className="px-3 text-[10px] uppercase font-semibold text-white/40 bg-black/80 absolute">or sign in with password</span>
                </div>

                <form onSubmit={handleAdminStep1} className="space-y-3">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">Admin Password</label>
                    <input
                      type="password"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Enter administrator password"
                      className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3.5 py-2.5 text-xs text-white placeholder:text-white/20 focus:border-[#e5373f] focus:outline-none"
                    />
                  </div>

                  {admin2FaSuccess && (
                    <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">
                      {admin2FaSuccess}
                    </p>
                  )}

                  {admin2FaError && (
                    <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
                      {admin2FaError}
                    </p>
                  )}

                  <p className="text-[11px] text-center leading-relaxed opacity-75">
                    Not in primary inbox? Check <b className={isLight ? "text-slate-900 font-extrabold" : "text-white"}>Spam</b> or <b className={isLight ? "text-slate-900 font-extrabold" : "text-white"}>Promotions</b> folder.
                  </p>

                  <button
                    type="submit"
                    disabled={admin2FaBusy || !adminPassword}
                    className="w-full rounded-lg bg-[#e5373f] py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-[#d42d35] transition disabled:opacity-50"
                  >
                    {admin2FaBusy ? 'Authorizing Password…' : 'Authorize with Password'}
                  </button>

                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      onClick={() => void handleRequestForgotOtp()}
                      disabled={forgotBusy}
                      className={`text-xs underline transition-colors ${isLight ? 'text-slate-700 hover:text-black font-medium' : 'text-white/50 hover:text-amber-400'}`}
                    >
                      {forgotBusy ? 'Dispatching Reset OTP…' : 'Forgot Admin Password? Reset via Email OTP'}
                    </button>
                  </div>
                </form>
              </div>
            ) : adminForgotMode === 'verify' ? (
              <form onSubmit={handleVerifyForgotOtpAndReset} className="space-y-4">
                <div className="border-b border-white/10 pb-3">
                  <span className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-amber-950 font-black' : 'text-amber-400'}`}>
                    Reset Admin Password &middot; Email Verification
                  </span>
                  <p className="text-xs opacity-50 mt-0.5">Enter the 6-digit OTP code sent to {access.email || 'your admin email'} and your new password.</p>
                </div>

                {forgotMsg && (
                  <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">
                    {forgotMsg}
                  </p>
                )}

                {forgotError && (
                  <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
                    {forgotError}
                  </p>
                )}

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-60 text-center block">6-Digit OTP</label>
                  <input
                    type="text"
                    maxLength={6}
                    required
                    value={forgotOtp}
                    onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="mt-1 w-full text-center tracking-[0.5em] text-xl font-mono rounded-xl border border-white/15 bg-black/60 px-4 py-2.5 text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">New Admin Password</label>
                  <input
                    type="password"
                    required
                    value={forgotNewPassword}
                    onChange={(e) => setForgotNewPassword(e.target.value)}
                    placeholder="Enter new strong password"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3.5 py-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={forgotBusy || forgotOtp.length !== 6 || !forgotNewPassword}
                  className="w-full rounded-full bg-amber-500 py-3 text-xs font-bold uppercase tracking-wider text-black shadow-lg hover:bg-amber-400 transition disabled:opacity-50"
                >
                  {forgotBusy ? 'Updating Password…' : 'Set New Password & Return →'}
                </button>

                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => setAdminForgotMode('none')}
                    className="text-xs opacity-50 hover:opacity-100"
                  >
                    &larr; Back to Admin Sign In
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleAdminStep2} className="space-y-4">
                <div className="border-b border-white/10 pb-3">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                    Step 2 of 2 &middot; Two-Factor Security Code
                  </span>
                  <p className="text-xs opacity-50 mt-0.5">We sent a 6-digit OTP code to {access.email || 'your admin email'}.</p>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/40 px-3.5 py-2 text-xs">
                  <span className="opacity-60">Code Expires In:</span>
                  <span className={`font-mono font-bold flex items-center gap-1.5 ${adminOtpTimer < 60 ? 'text-red-400' : 'text-emerald-400'}`}>
                    <Clock className="w-3.5 h-3.5 text-current" />
                    <span>{Math.floor(adminOtpTimer / 60)}:{(adminOtpTimer % 60).toString().padStart(2, '0')}</span>
                  </span>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-60 text-center block">6-Digit 2FA OTP</label>
                  <input
                    type="text"
                    maxLength={6}
                    required
                    value={adminOtp}
                    onChange={(e) => setAdminOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="mt-1 w-full text-center tracking-[0.5em] text-2xl font-mono rounded-xl border border-white/15 bg-black/60 px-4 py-3 text-white focus:border-[#e5373f] focus:outline-none"
                  />
                </div>

                {admin2FaSuccess && (
                  <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">
                    {admin2FaSuccess}
                  </p>
                )}

                {admin2FaError && (
                  <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
                    {admin2FaError}
                  </p>
                )}

                <p className="text-[11px] text-center leading-relaxed opacity-75">
                  Not in primary inbox? Check <b className={isLight ? "text-slate-900 font-extrabold" : "text-white"}>Spam</b> or <b className={isLight ? "text-slate-900 font-extrabold" : "text-white"}>Promotions</b> folder.
                </p>

                <button
                  type="submit"
                  disabled={admin2FaBusy || adminOtp.length !== 6 || adminOtpTimer <= 0}
                  className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2.5 text-xs font-semibold text-white shadow-sm transition disabled:opacity-50"
                >
                  {admin2FaBusy ? 'Authorizing Console…' : 'Unlock Admin Terminal'}
                </button>

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setAdmin2FaStep('password')}
                    className="text-xs opacity-50 hover:opacity-100"
                  >
                    &larr; Back to Options
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendAdminOtp()}
                    disabled={admin2FaBusy || adminOtpTimer > 540}
                    className="text-xs text-[#ff5252] hover:underline disabled:opacity-30"
                  >
                    Resend Code
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>,
    );
  }

  /* ---------------------------------------------------- TAB 1: OVERVIEW & KPIS */
  const renderOverview = () => (
    <div className="space-y-8">
      {/* Top Stats Cards */}
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
        {/* LIVE FASHN.AI ACCOUNT CREDITS */}
        <div className={`${cardClass} border-[#e5373f]/30 bg-[#e5373f]/5 shadow-sm`}>
          <div className="flex items-center justify-between opacity-80">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#ff5252]">Live Fashn.ai Balance</span>
            <button
              type="button"
              onClick={() => void loadFashnCredits()}
              disabled={fashnCreditsLoading}
              title="Refresh live credits from Fashn.ai API"
              className="text-xs p-1 rounded-md hover:bg-white/10 transition"
            >
              <RefreshCw className={`h-3 w-3 ${fashnCreditsLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <div className="mt-4 flex items-baseline gap-2">
            <span className={`text-3xl font-extrabold ${isLight ? 'text-amber-950 font-black' : 'text-amber-400'}`}>
              {fashnCredits?.configured === false ? 'Key Not Set' : (fashnCredits?.total ?? '—')}
            </span>
            <span className="text-xs opacity-60">actual credits</span>
          </div>
          <div className="mt-3 flex items-center justify-between text-[10px] opacity-70">
            <span>On-Demand: <strong>{fashnCredits?.onDemand ?? 0}</strong></span>
            <span>Sub: <strong>{fashnCredits?.subscription ?? 0}</strong></span>
          </div>
          {fashnCredits?.error && (
            <p className="mt-1.5 text-[10px] text-amber-500 truncate"title={fashnCredits.error}>
              {fashnCredits.error}
            </p>
          )}
        </div>

        {/* Total Registered Users — PROMINENT DISPLAY */}
        <div className={cardClass}>
          <div className="flex items-center justify-between opacity-60">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Total Registered Users</span>
            <Users className="h-4 w-4" />
          </div>
          <div className="mt-4 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-[#e5373f]">{usersList.length}</span>
            <span className="text-xs opacity-60">registered accounts</span>
          </div>
          <div className="mt-3 text-[11px] opacity-70">
            Status: <span className="font-semibold text-emerald-500">Live & Tracked</span>
          </div>
        </div>

        <div className={cardClass}>
          <div className="flex items-center justify-between opacity-60">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Active Custom Requests</span>
            <Inbox className="h-4 w-4" />
          </div>
          <div className="mt-4 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold">{pendingRequestsCount}</span>
            <span className="text-xs opacity-60">pending / working</span>
          </div>
          <div className="mt-3 text-[11px] opacity-70">
            Delivered: <span className="text-emerald-500 font-semibold">{deliveredRequestsCount}</span>
          </div>
        </div>

        <div className={cardClass}>
          <div className="flex items-center justify-between opacity-60">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Custom Orders</span>
            <Inbox className="h-4 w-4" />
          </div>
          <div className="mt-4 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold">{customRequests.length}</span>
            <span className="text-xs opacity-60">total requests</span>
          </div>
          <div className="mt-3 text-[11px] opacity-70">
            Pending: <span className={`font-semibold ${isLight ? 'text-amber-950 font-black' : 'text-amber-500'}`}>{pendingRequestsCount}</span>
          </div>
        </div>

        <div className={cardClass}>
          <div className="flex items-center justify-between opacity-60">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Model Library</span>
            <Layers className="h-4 w-4" />
          </div>
          <div className="mt-4 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold">{modelCount}</span>
            <span className="text-xs opacity-60">poses ready</span>
          </div>
          <div className="mt-3 text-[11px] opacity-70">
            Categories: <span className="font-semibold">{categories.length}</span>
          </div>
        </div>
      </div>

      {/* System Health Status Grid — Storage Operational Fix */}
      <div className={cardClass}>
        <h3 className="text-xs font-semibold uppercase tracking-[0.2em] opacity-60">Core Services & Storage Engines</h3>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">Fashn.ai Engine</span>
              {pill(Boolean(settings?.apiKeySet), 'Connected', 'Missing')}
            </div>
            <p className="mt-2 text-[11px] opacity-60 truncate">
              Key: {settings?.apiKeyMasked || 'None configured'}
            </p>
          </div>

          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">Cloudinary Storage</span>
              {pill(Boolean(settings?.cloudinaryApiKeySet), 'Active CDN', 'Not set')}
            </div>
            <p className="mt-2 text-[11px] opacity-60 truncate">
              Name: {settings?.cloudinaryCloudName || 'None'}
            </p>
          </div>

          {/* Storage is fixed — displays Active and Operational */}
          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">Accounts Storage</span>
              <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-[#2563EB] text-white border border-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {settings?.storage === 'mongodb' ? 'MongoDB Active' : 'Local File Active'}
              </span>
            </div>
            <p className="mt-2 text-[11px] opacity-60 truncate">
              {settings?.storage === 'mongodb' ? 'MongoDB Cluster' : 'server/data/users.json (Operational)'}
            </p>
          </div>

          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">ImgBB Mirroring</span>
              {pill(Boolean(settings?.imgbbSet), 'Connected', 'Local Only')}
            </div>
            <p className="mt-2 text-[11px] opacity-60 truncate">
              {settings?.imgbbMasked || 'Local assets primary'}
            </p>
          </div>
        </div>
      </div>

      {/* Live Storage Quotas Card */}
      <div className={`${cardClass} border-blue-500/20 bg-blue-500/5`}>
        <div className="flex items-center justify-between mb-4">
          <span className="text-xs font-bold uppercase tracking-wider text-blue-400">
             Live Storage Quotas & System Capacity
          </span>
          <button
            type="button"
            onClick={() => void loadStorageStatus()}
            className="text-xs p-1 rounded hover:bg-white/10 transition"
            title="Refresh storage quotas"
          >
            <RefreshCw className="h-3 w-3 text-blue-400" />
          </button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/40'}`}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">Disk Storage (Generated Renders)</span>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold">{storageStatus?.disk.generatedHuman || '0 B'}</span>
              <span className="text-xs opacity-60">({storageStatus?.disk.generatedCount || 0} images)</span>
            </div>
            <p className="mt-2 text-[10px] opacity-60">
              Local Render Outputs · Safe & Persistent
            </p>
          </div>

          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/40'}`}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">MongoDB Database Size</span>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold text-emerald-400">{storageStatus?.database.dataSizeHuman || '0 B'}</span>
              <span className="text-xs opacity-60">({storageStatus?.database.collections || 0} collections)</span>
            </div>
            <p className="mt-2 text-[10px] opacity-60">
              {storageStatus?.database.connected ? 'MongoDB Cloud Cluster Connected' : 'Local JSON Storage'}
            </p>
          </div>

          <div className={`rounded-2xl border p-4 ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-black/40'}`}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">Hosted CDN Images</span>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold text-[#E7CFA4]">{storageStatus?.hosted.totalHostedImages || 0}</span>
              <span className="text-xs opacity-60">synced assets</span>
            </div>
            <p className="mt-2 text-[10px] opacity-60">
              Persistent ImgBB / Cloudinary mirrors
            </p>
          </div>
        </div>
      </div>

      {/* Quick Jump Callout */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 rounded-2xl border border-[#e5373f]/30 bg-gradient-to-r from-[#e5373f]/10 to-transparent p-6">
        <div>
          <h4 className="text-sm font-bold">Review Client Orders & Deliver Bespoke Renders</h4>
          <p className="mt-1 text-xs opacity-70">
            {pendingRequestsCount} custom client order{pendingRequestsCount === 1 ? '' : 's'} waiting for 24–48h delivery review.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setActiveTab('requests')}
          className="rounded-full bg-[#e5373f] px-6 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-lg shadow-[#e5373f]/30 hover:bg-[#d42d35] transition-colors"
        >
          Open Reply Terminal &rarr;
        </button>
      </div>
    </div>
  );

  /* ---------------------------------------------------- TAB 2: CUSTOM ORDERS & DISPATCH DESK */
  const renderRequests = () => (
    <div className="space-y-6">
      {/* 2 Working Tabs: Received Requests (from Clients) & Send Delivery (to User) */}
      <div className="flex items-center gap-3 border-b pb-4 border-white/10">
        <button
          type="button"
          onClick={handleOpenReceivedTab}
          className={`flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase tracking-wider transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5373f] ${adminRequestsTab === 'receive'
            ? isLight
              ? 'bg-gray-900 text-white shadow-sm'
              : 'bg-white text-gray-900 shadow-sm'
            : isLight
              ? 'bg-[#2563EB] text-white hover:bg-gray-300'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
        >
          <Inbox className="w-3.5 h-3.5" />
          <span>Received Requests</span>
          {unreadClientRequestsCount > 0 ? (
            <span className="rounded-full bg-[#e5373f] px-2 py-0.5 text-[10px] font-bold text-white">
              {unreadClientRequestsCount} New
            </span>
          ) : (
            <span className="text-[10px] opacity-75">({customRequests.length})</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setAdminRequestsTab('send');
            void loadAdminDeliveries();
            if (usersList.length === 0) void loadUsers();
          }}
          className={`flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase tracking-wider transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5373f] ${adminRequestsTab === 'send'
            ? isLight
              ? 'bg-gray-900 text-white shadow-sm'
              : 'bg-white text-gray-900 shadow-sm'
            : isLight
              ? 'bg-[#2563EB] text-white hover:bg-gray-300'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
        >
          <Send className="w-3.5 h-3.5" />
          <span>Send Delivery to User</span>
          {adminDeliveries.length > 0 && (
            <span className="text-[10px] opacity-75">({adminDeliveries.length})</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setAdminRequestsTab('bin');
            void loadBin();
          }}
          className={`flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase tracking-wider transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5373f] ${adminRequestsTab === 'bin'
            ? isLight
              ? 'bg-gray-900 text-white shadow-sm'
              : 'bg-white text-gray-900 shadow-sm'
            : isLight
              ? 'bg-[#2563EB] text-white hover:bg-gray-300'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Recycle Bin</span>
          {binCount > 0 && (
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">
              {binCount}
            </span>
          )}
        </button>
      </div>

      {adminRequestsTab === 'receive' ? (
        <>
          {/* Header & Filter Bar */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold tracking-tight">Client Custom Studio Requests</h2>
              <p className="text-xs opacity-60">
                Review garments, models, and custom notes submitted by clients with 24–48h SLA countdowns.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {(['all', 'queued', 'in_progress', 'delivered'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  onClick={() => setRequestFilter(filter)}
                  className={`rounded-full px-3.5 py-1 text-xs font-semibold capitalize transition-colors ${requestFilter === filter
                    ? isLight
                      ? 'bg-gray-900 text-white'
                      : 'bg-white text-gray-900'
                    : isLight
                      ? 'bg-[#2563EB] text-white hover:bg-gray-300'
                      : 'bg-white/5 text-white/50 hover:bg-white/10 hover:text-white'
                    }`}
                >
                  {filter.replace('_', ' ')}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void loadCustomRequests()}
                className={`rounded-full border px-3 py-1 text-xs transition-colors ${isLight ? 'border-gray-300 text-gray-700 hover:bg-gray-100' : 'border-white/15 text-white/50 hover:text-white'
                  }`}
              >
                Refresh
              </button>
            </div>
          </div>

          {requestsLoading ? (
            <div className="py-20 text-center text-sm opacity-50">Loading bespoke requests…</div>
          ) : filteredRequests.length === 0 ? (
            <div className={`${cardClass} p-12 text-center opacity-40 text-sm`}>
              No orders found under "{requestFilter}".
            </div>
          ) : (
            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {filteredRequests.map((req) => {
                const isDelivered = req.status === 'delivered';
                const elapsedHours = (Date.now() - req.createdAt) / (1000 * 60 * 60);
                const hoursLeft = Math.max(0, req.deadlineHours - elapsedHours);

                return (
                  <div
                    key={req.id}
                    className={`${cardClass} flex flex-col justify-between`}
                  >
                    <div>
                      {/* Top Header */}
                      <div className={`flex items-center justify-between gap-2 border-b pb-3 ${isLight ? 'border-gray-200' : 'border-white/5'}`}>
                        <span className="text-[11px] font-semibold truncate flex items-center gap-1.5">
                          <UserIcon className="h-3 w-3 text-current/70" />
                          <span>{req.userEmail || 'Client'}</span>
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${req.status === 'delivered'
                            ? 'bg-[#2563EB] text-white border border-emerald-300'
                            : req.status === 'in_progress'
                              ? 'bg-blue-100 text-blue-800 border border-blue-300'
                              : 'bg-amber-100 text-amber-800 border border-amber-300'
                            }`}
                        >
                          {req.status === 'delivered'
                            ? 'Delivered'
                            : req.status === 'in_progress'
                              ? 'Working'
                              : 'Queued'}
                        </span>
                      </div>

                      {/* SLA Countdown Timer */}
                      <div className="mt-3 flex items-center justify-between text-[11px]">
                        <span className="opacity-60">SLA 48h Window:</span>
                        <span className={`font-mono font-semibold ${isDelivered ? 'text-emerald-600' : hoursLeft < 12 ? 'text-red-600' : isLight ? 'text-amber-950 font-black' : 'text-amber-500'}`}>
                          {isDelivered ? 'Completed' : `${Math.floor(hoursLeft)}h ${Math.floor((hoursLeft % 1) * 60)}m remaining`}
                        </span>
                      </div>

                      {/* Badges: Type & Visual Color Swatch */}
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {req.requestType && (
                          <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider ${isLight ? 'bg-[#2563EB] text-white' : 'bg-white/10 text-white/80'}`}>
                            {req.requestType === 'both' ? 'Stills + Video' : req.requestType === 'video' ? 'Video' : '2K Stills'}
                          </span>
                        )}
                        {req.color && (
                          <div className={`inline-flex items-center gap-2 rounded-xl px-2.5 py-1 border shadow-sm ${isLight ? 'border-gray-300 bg-white' : 'border-white/15 bg-black/50'}`}>
                            <span
                              className="inline-block h-4 w-4 rounded-full border border-black/30 shadow-inner shrink-0"
                              style={{
                                backgroundColor: req.color.includes('#')
                                  ? req.color.match(/#[0-9a-fA-F]{3,6}/)?.[0] || req.color
                                  : req.color,
                              }}
                            />
                            <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400">
                              {req.color}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const raw = req.color || '';
                                const hex = raw.match(/#[0-9a-fA-F]{3,6}/)?.[0] || raw;
                                if (hex) navigator.clipboard.writeText(hex);
                              }}
                              className="text-[10px] font-semibold text-emerald-500 hover:underline ml-0.5"
                              title="Copy Hex Color"
                            >
                              Copy
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Garment & Model Poses */}
                      <div className="mt-3.5 space-y-2">
                        <div className="flex gap-2">
                          <div
                            className={`group relative cursor-pointer overflow-hidden rounded-2xl border w-24 shrink-0 ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/5 bg-white/5'}`}
                            onClick={() => req.clothUrl && setLightboxImg(req.clothUrl)}
                          >
                            {req.clothUrl ? (
                              <img src={req.clothUrl} alt="Garment"className="aspect-[3/4] w-full object-cover" />
                            ) : (
                              <div className="flex aspect-[3/4] w-full items-center justify-center text-xs opacity-30">
                                <Layers className="h-6 w-6" />
                              </div>
                            )}
                            <p className="absolute bottom-0 inset-x-0 bg-black/60 py-1 text-center text-[9px] text-white backdrop-blur-sm truncate px-1">
                              {req.clothName || 'Garment'}
                            </p>
                          </div>

                          {/* Multi-pose models (Up to 5 poses) */}
                          <div className="flex flex-1 gap-2 overflow-x-auto pb-1">
                            {req.modelImages && req.modelImages.length > 0 ? (
                              req.modelImages.map((mUrl, mIdx) => (
                                <div
                                  key={mIdx}
                                  className={`group relative cursor-pointer overflow-hidden rounded-xl border w-24 shrink-0 shadow-sm ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/10 bg-white/5'}`}
                                  onClick={() => setLightboxImg(mUrl)}
                                >
                                  <img src={mUrl} alt={`Pose ${mIdx + 1}`} className="aspect-[3/4] w-full object-cover" />
                                  <div className="absolute top-1 left-1 rounded bg-black/80 px-1.5 py-0.5 text-[8px] font-bold text-amber-400">
                                    Pose {mIdx + 1}
                                  </div>
                                </div>
                              ))
                            ) : req.modelUrl ? (
                              <div
                                className={`group relative cursor-pointer overflow-hidden rounded-2xl border w-24 shrink-0 ${isLight ? 'border-gray-200 bg-gray-100' : 'border-white/5 bg-white/5'}`}
                                onClick={() => setLightboxImg(req.modelUrl || '')}
                              >
                                <img src={req.modelUrl} alt="Model"className="aspect-[3/4] w-full object-cover" />
                                <p className="absolute bottom-0 inset-x-0 bg-black/60 py-1 text-center text-[9px] text-white backdrop-blur-sm truncate px-1">
                                  {req.modelName || 'Model'}
                                </p>
                              </div>
                            ) : (
                              <div className={`flex flex-1 items-center justify-center rounded-2xl border text-xs opacity-40 ${isLight ? 'border-gray-200' : 'border-white/5'}`}>
                                No model uploaded
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Customer Instructions */}
                      {req.prompt && (
                        <div className={`mt-3 rounded-2xl border p-3 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/5 bg-black/40'}`}>
                          <p className="text-[10px] font-semibold uppercase tracking-wider opacity-60">Instructions</p>
                          <p className="mt-1 text-xs opacity-90 leading-relaxed italic line-clamp-3">"{req.prompt}"</p>
                        </div>
                      )}

                      {/* Admin Reply If Any */}
                      {req.adminReply && (
                        <div className="mt-2.5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-600 dark:text-emerald-300">
                          <span className="font-semibold text-emerald-500">Your Reply: </span>
                          {req.adminReply}
                        </div>
                      )}

                      {/* Delivered Image Preview */}
                      {req.deliveredImageUrl && (
                        <div className="mt-2.5">
                          <p className="text-[10px] font-semibold opacity-60 uppercase tracking-wider mb-1">Delivered Asset</p>
                          <img
                            src={req.deliveredImageUrl}
                            alt="Delivered"
                            onClick={() => setLightboxImg(req.deliveredImageUrl || '')}
                            className="h-20 w-full rounded-xl object-cover border border-emerald-500/40 cursor-pointer shadow-sm"
                          />
                        </div>
                      )}

                      {/* Delivered File Download Badge */}
                      {req.deliveredFileName && (
                        <div className="mt-2.5 rounded-xl border border-blue-500/30 bg-blue-500/10 p-2 text-xs flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 truncate">
                            <Paperclip className="h-3 w-3 text-blue-400" />
                            <span className="font-semibold text-blue-400 truncate">{req.deliveredFileName}</span>
                          </div>
                          {req.deliveredFileUrl && (
                            <a
                              href={req.deliveredFileUrl}
                              download={req.deliveredFileName}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded-lg bg-blue-500/20 px-2 py-0.5 text-[10px] font-bold text-blue-300 hover:bg-blue-500/40"
                            >
                              Download
                            </a>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Action Buttons */}
                    <div className={`mt-5 space-y-2 border-t pt-3 ${isLight ? 'border-gray-200' : 'border-white/5'}`}>
                      <button
                        type="button"
                        onClick={() => void handleDownloadOrderZip(req)}
                        disabled={downloadingZipId === req.id}
                        className={`w-full flex items-center justify-center gap-2 rounded-full py-2.5 text-xs font-semibold uppercase tracking-wider transition-all shadow-sm ${isLight
                          ? 'border border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
                          : 'border border-white/15 bg-white/5 text-white hover:bg-white/10'
                          }`}
                      >
                        {downloadingZipId === req.id ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            <span>Packaging ZIP…</span>
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            <span>Download order ZIP</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRequest(req);
                          setReplyStatus(req.status || 'in_progress');
                          setReplyMessage(req.adminReply || '');
                          setReplyImageUrl(req.deliveredImageUrl || '');
                        }}
                        className="w-full rounded-full bg-[#e5373f] py-2.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#d42d35] transition-colors shadow-sm"
                      >
                        {req.status === 'delivered' ? 'Edit delivery / reply' : 'Reply & deliver render'}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteAdminRequest(req.id)}
                        className={`w-full flex items-center justify-center gap-1.5 rounded-full py-2 text-xs font-semibold text-red-500 hover:bg-red-500/10 transition border border-red-500/20 cursor-pointer`}
                        title="Move this custom request to the recycle bin"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Move to Bin</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Reply & Delivery Modal (With Direct File Upload & URL input) */}
          {selectedRequest && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
              <div className={`w-full max-w-lg rounded-2xl border p-7 shadow-2xl ${isLight ? 'bg-white border-gray-300 text-gray-900' : 'bg-[#111116] border-white/20 text-white'}`}>
                <div className={`flex items-center justify-between border-b pb-4 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                  <div>
                    <h3 className="text-base font-semibold">Order reply & delivery desk</h3>
                    <p className="text-xs opacity-60">Client: {selectedRequest.userEmail}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleDownloadOrderZip(selectedRequest)}
                      disabled={downloadingZipId === selectedRequest.id}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all shadow-sm ${isLight
                        ? 'border border-gray-300 bg-gray-50 text-gray-800 hover:bg-gray-100'
                        : 'border border-white/20 bg-white/10 text-white hover:bg-white/20'
                        }`}
                      title="Download all order images and text details in a combined ZIP"
                    >
                      {downloadingZipId === selectedRequest.id ? (
                        <>
                          <RefreshCw className="h-3 w-3 animate-spin" />
                          <span>Packaging…</span>
                        </>
                      ) : (
                        <>
                          <Download className="h-3 w-3" />
                          <span>Download ZIP</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedRequest(null)}
                      className={`rounded-full p-2 transition-colors ${isLight ? 'bg-gray-100 hover:bg-[#2563EB] text-white' : 'bg-white/10 hover:bg-white/20 text-white'}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-5 space-y-4">
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider opacity-60">Update Workflow Status</label>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {(['queued', 'in_progress', 'delivered'] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setReplyStatus(s)}
                          className={`rounded-xl py-2 text-xs font-semibold capitalize transition-colors ${replyStatus === s
                            ? s === 'delivered'
                              ? 'bg-emerald-600 text-white shadow-sm'
                              : s === 'in_progress'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'bg-amber-600 text-white shadow-sm'
                            : isLight
                              ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white'
                              : 'bg-white/5 text-white/50 hover:bg-white/10'
                            }`}
                        >
                          {s.replace('_', ' ')}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider opacity-60">Admin Reply Message to Client</label>
                    <textarea
                      value={replyMessage}
                      onChange={(e) => setReplyMessage(e.target.value)}
                      rows={3}
                      placeholder="e.g. Your bespoke athletic team jersey render is complete! Logos and seams verified."
                      className={`mt-2 w-full rounded-2xl border p-3 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900 focus:border-gray-500' : 'border-white/10 bg-black/60 text-white focus:border-white/40'
                        }`}
                    />
                  </div>

                  {/* Direct File Attachment (Any File Type: ZIP, PDF, Video, Image, PSD, etc.) */}
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider opacity-60">
                      Delivered File or Asset Attachment (Any Format: ZIP, PDF, Video, Image, etc.)
                    </label>
                    <div className="mt-2 flex flex-wrap gap-2 items-center">
                      <input
                        ref={replyFileInput}
                        type="file"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          if (file.type.startsWith('image/')) {
                            const comp = await compressImageForUpload(file);
                            setReplyAttachment({
                              dataUrl: comp.dataUrl,
                              name: comp.name,
                              size: comp.size,
                              type: comp.mimeType,
                            });
                            setReplyImageUrl(comp.dataUrl);
                          } else {
                            const dataUrl = await fileToDataUrl(file);
                            setReplyAttachment({
                              dataUrl,
                              name: file.name,
                              size: file.size,
                              type: file.type || 'application/octet-stream',
                            });
                          }
                          if (replyStatus !== 'delivered') setReplyStatus('delivered');
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => replyFileInput.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5373f] bg-[#e5373f]/10 px-4 py-2 text-xs font-semibold text-[#e5373f] hover:bg-[#e5373f] hover:text-white transition-colors"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        <span>Upload file from device</span>
                      </button>
                      <span className="text-[11px] opacity-40">or paste direct download / image link below</span>
                    </div>

                    {replyAttachment && (
                      <div className={`mt-2 flex items-center justify-between rounded-xl border p-2.5 text-xs ${isLight ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'}`}>
                        <div className="flex items-center gap-2 truncate">
                          <FileText className="h-3.5 w-3.5" />
                          <strong className="truncate">{replyAttachment.name}</strong>
                          <span className="opacity-60 text-[10px]">({Math.round(replyAttachment.size / 1024)} KB)</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setReplyAttachment(null)}
                          className="text-xs text-red-500 hover:text-red-700 ml-2"
                        >
                          Remove
                        </button>
                      </div>
                    )}

                    <input
                      type="text"
                      value={replyAttachment ? `Attached: ${replyAttachment.name}` : replyImageUrl}
                      onChange={(e) => setReplyImageUrl(e.target.value)}
                      placeholder="https://... or direct download link"
                      className={inputClass}
                    />
                  </div>

                  {replyImageUrl && !replyAttachment && (
                    <div className={`rounded-2xl border p-2 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-black/30'}`}>
                      <p className="text-[10px] opacity-60 uppercase mb-1">Delivered Preview</p>
                      <img src={replyImageUrl} alt="Delivery preview"className="max-h-36 w-auto rounded-lg mx-auto object-contain shadow" />
                    </div>
                  )}
                </div>

                <div className={`mt-6 flex items-center justify-end gap-3 border-t pt-4 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                  <button
                    type="button"
                    onClick={() => setSelectedRequest(null)}
                    className="rounded-full px-5 py-2 text-xs opacity-60 hover:opacity-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendReply()}
                    disabled={replySaving}
                    className="rounded-full bg-[#e5373f] px-6 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50 transition-colors shadow-md"
                  >
                    {replySaving ? 'Saving & Delivering…' : 'Save Reply & Deliver'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      ) : adminRequestsTab === 'send' ? (
        /* ============= SEND DELIVERY TO USER VIEW ============= */
        <div className="space-y-6">
          {/* Dispatch Form Card */}
          <div className={cardClass}>
            <div className="flex items-center gap-2 mb-2 pb-2 border-b border-white/10">
              <Send className="w-4 h-4 text-[#e5373f]" />
              <h3 className="text-base font-bold">Dispatch Assets to Selected Client Account</h3>
            </div>
            <p className="text-xs opacity-60 mb-5">
              Select any registered user to send finished photos, videos, ZIP packages, folders, or direct instructions. Deliveries appear instantly in their studio dashboard with unread notification badges.
            </p>

            {dispatchSuccess && (
              <div className="mb-4 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{dispatchSuccess}</span>
              </div>
            )}

            {dispatchError && (
              <div className="mb-4 p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{dispatchError}</span>
              </div>
            )}

            <div className="space-y-4">
              {/* Recipient User Selector */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5 opacity-80">
                  Select Recipient Client Account <span className="text-red-500">*</span>
                </label>
                <select
                  value={dispatchRecipientId}
                  onChange={(e) => setDispatchRecipientId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">-- Choose User Account ({usersList.length} registered) --</option>
                  {usersList.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name ? `${u.name} (${u.email})` : u.email} — Plan: {u.tier || 'free'} (Credits: {u.credits})
                    </option>
                  ))}
                </select>
              </div>

              {/* Delivery Type Picker */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5 opacity-80">
                  Delivery Asset Type <span className="text-red-500">*</span>
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {[
                    { id: 'photo', label: 'Photo Render', icon: Camera },
                    { id: 'video', label: 'Video Clip', icon: Film },
                    { id: 'zip', label: 'ZIP Package', icon: FileArchive },
                    { id: 'folder', label: 'Folder Assets', icon: Folder },
                    { id: 'text', label: 'Message / Notes', icon: MessageSquare },
                  ].map((t) => {
                    const Icon = t.icon;
                    const isActive = dispatchType === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => { setDispatchType(t.id as any); setDispatchFiles([]); setDispatchFile(null); }}
                        className={`p-3 rounded-2xl border text-xs font-semibold flex flex-col items-center gap-1.5 transition cursor-pointer ${isActive
                          ? 'bg-[#e5373f] text-white border-[#e5373f] shadow-md'
                          : isLight
                            ? 'bg-gray-100 hover:bg-[#2563EB] text-white border-gray-300 text-gray-800'
                            : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                          }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Title Input */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1 opacity-80">
                  Delivery Title / Subject <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. Bespoke Tracksuit Final 6-Pose Collection"
                  value={dispatchTitle}
                  onChange={(e) => setDispatchTitle(e.target.value)}
                  className={inputClass}
                />
              </div>

              {/* Text Message */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1 opacity-80">
                  Instructions or Notes for Client (Optional)
                </label>
                <textarea
                  rows={3}
                  placeholder="Enter detailed garment remarks, resolution guidelines, or studio feedback for the user..."
                  value={dispatchMessage}
                  onChange={(e) => setDispatchMessage(e.target.value)}
                  className={inputClass}
                />
              </div>

              {/* Quick Pick from User Sets & Generations */}
              <div className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${isLight ? 'border-[#C9A468]/40 bg-[#C9A468]/20 text-[#E7CFA4]' : 'border-[#C9A468]/40 bg-[#C9A468]/15 text-white'
                }`}>
                <div>
                  <p className="text-xs font-bold flex items-center gap-1.5 text-[#E7CFA4]">
                    <Package className="w-4 h-4" />
                    <span>Select from User Sets or AI Generated Renders</span>
                  </p>
                  <p className={`text-[11px] mt-0.5 ${isLight ? 'text-[#E7CFA4]' : 'text-[#E7CFA4]'}`}>
                    Choose from {adminUploadSetsList.length} User Upload Sets or {generationsList.filter(g => g.url || g.outputUrl).length} Completed Renders. Send as photo or bundle into ZIP.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (adminUploadSetsList.length === 0) void loadAdminUploadSets();
                    if (generationsList.length === 0) void loadGenerations();
                    setShowAssetPickerModal(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-[#C9A468] text-[#1A1408] hover:bg-[#C9A468] text-[#1A1408] text-white text-xs font-bold transition flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap"
                >
                  <Package className="w-3.5 h-3.5" />
                  <span>Browse &amp; Pick Assets</span>
                </button>
              </div>

              {/* Multi-Asset Selector: Photos, Videos, ZIP, Folder, Any Files */}
              {dispatchType !== 'text' && (
                <div className="space-y-3 pt-1">
                  <div className="flex items-center justify-between">
                    <label className="block text-[11px] font-bold uppercase tracking-wider opacity-80">
                      Attach Production Assets (Any number of photos, videos, ZIPs, or folders)
                    </label>
                    {dispatchAssets.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchAssets([]);
                          setDispatchFile(null);
                          setDispatchFiles([]);
                        }}
                        className="text-[11px] text-red-500 hover:underline font-semibold"
                      >
                        Clear All ({dispatchAssets.length})
                      </button>
                    )}
                  </div>

                  {/* Hidden multi-file inputs */}
                  <input
                    type="file"
                    ref={dispatchPhotoInputRef}
                    multiple
                    accept="image/*,.png,.jpg,.jpeg,.webp"
                    className="hidden"
                    onChange={(e) => void addFilesToDispatch(e.target.files, 'photo')}
                  />
                  <input
                    type="file"
                    ref={dispatchVideoInputRef}
                    multiple
                    accept="video/*,.mp4,.mov,.webm,.mkv"
                    className="hidden"
                    onChange={(e) => void addFilesToDispatch(e.target.files, 'video')}
                  />
                  <input
                    type="file"
                    ref={dispatchZipInputRef}
                    multiple
                    accept=".zip,.rar,.tar,.gz,.7z,application/zip,application/x-zip-compressed"
                    className="hidden"
                    onChange={(e) => void addFilesToDispatch(e.target.files, 'zip')}
                  />
                  <input
                    type="file"
                    ref={dispatchFolderInputRef}
                    {...({ webkitdirectory: '', directory: '', multiple: true } as any)}
                    className="hidden"
                    onChange={(e) => void addFilesToDispatch(e.target.files, 'folder')}
                  />
                  <input
                    type="file"
                    ref={dispatchFileInputRef}
                    multiple
                    className="hidden"
                    onChange={handleDispatchFileSelected}
                  />

                  {/* Attachment Action Buttons */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <button
                      type="button"
                      onClick={() => dispatchPhotoInputRef.current?.click()}
                      className={`p-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${isLight ? 'border-[#C9A468]/45 bg-[#C9A468]/20 hover:bg-[#C9A468]/20 text-[#E7CFA4]' : 'border-[#C9A468]/40 bg-[#C9A468]/15 hover:bg-[#C9A468]/15 text-[#E7CFA4]'
                        }`}
                    >
                      <Camera className="w-4 h-4 text-[#E7CFA4]" />
                      <span>+ Add Photos</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => dispatchVideoInputRef.current?.click()}
                      className={`p-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${isLight ? 'border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-blue-900' : 'border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300'
                        }`}
                    >
                      <Film className="w-4 h-4 text-blue-400" />
                      <span>+ Add Videos</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => dispatchZipInputRef.current?.click()}
                      className={`p-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${isLight ? 'border-[#264173] bg-[#0f1f3d] hover:bg-[#162d57] text-[#eef4ff]' : 'border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
                        }`}
                    >
                      <FileArchive className="w-4 h-4 text-amber-400" />
                      <span>+ Add ZIP</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => dispatchFolderInputRef.current?.click()}
                      className={`p-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${isLight ? 'border-emerald-200 bg-emerald-50/70 hover:bg-[#2563EB] text-white' : 'border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300'
                        }`}
                    >
                      <Folder className="w-4 h-4 text-emerald-400" />
                      <span>+ Upload Folder</span>
                    </button>
                  </div>

                  {/* Attached Assets Queue List */}
                  {dispatchAssets.length > 0 && (
                    <div className="space-y-2 mt-3 pt-2 border-t border-white/10">
                      <div className="flex items-center justify-between text-[11px] opacity-75">
                        <span className="font-bold">
                          {dispatchAssets.length} Attached Asset(s):{' '}
                          {dispatchAssets.filter((a) => a.type === 'photo').length > 0 && `${dispatchAssets.filter((a) => a.type === 'photo').length} Photos `}
                          {dispatchAssets.filter((a) => a.type === 'video').length > 0 && `· ${dispatchAssets.filter((a) => a.type === 'video').length} Videos `}
                          {dispatchAssets.filter((a) => a.type === 'zip').length > 0 && `· ${dispatchAssets.filter((a) => a.type === 'zip').length} ZIPs `}
                          {dispatchAssets.filter((a) => a.type === 'folder').length > 0 && `· ${dispatchAssets.filter((a) => a.type === 'folder').length} Folders `}
                        </span>
                        <span>Total: {(dispatchAssets.reduce((acc, a) => acc + (a.size || 0), 0) / (1024 * 1024)).toFixed(2)} MB</span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5 max-h-64 overflow-y-auto p-2 rounded-2xl border border-white/10 bg-black/20">
                        {dispatchAssets.map((item, idx) => {
                          const isPhoto = item.type === 'photo';
                          const isVid = item.type === 'video';
                          const isZip = item.type === 'zip';
                          return (
                            <div
                              key={idx}
                              className="group relative aspect-[3/4] rounded-xl overflow-hidden border border-white/10 bg-black/40 flex flex-col justify-between p-1.5 shadow"
                            >
                              {isPhoto ? (
                                <img src={item.preview || item.dataUrl} alt={item.name} className="w-full h-full object-cover rounded-lg" />
                              ) : isVid ? (
                                <div className="w-full h-full rounded-lg bg-blue-950/40 flex flex-col items-center justify-center p-2 text-center text-blue-300">
                                  <Film className="w-8 h-8 mb-1 opacity-80" />
                                  <span className="text-[9px] font-mono font-bold uppercase">Video</span>
                                </div>
                              ) : isZip ? (
                                <div className="w-full h-full rounded-lg bg-amber-950/40 flex flex-col items-center justify-center p-2 text-center text-amber-300">
                                  <FileArchive className="w-8 h-8 mb-1 opacity-80" />
                                  <span className="text-[9px] font-mono font-bold uppercase">ZIP Package</span>
                                </div>
                              ) : (
                                <div className="w-full h-full rounded-lg bg-emerald-950/40 flex flex-col items-center justify-center p-2 text-center text-emerald-300">
                                  <Folder className="w-8 h-8 mb-1 opacity-80" />
                                  <span className="text-[9px] font-mono font-bold uppercase">Folder File</span>
                                </div>
                              )}

                              {/* Remove Button */}
                              <button
                                type="button"
                                onClick={() => setDispatchAssets((prev) => prev.filter((_, i) => i !== idx))}
                                className="absolute top-1 right-1 rounded-full bg-red-600/90 hover:bg-red-700 p-1 text-white shadow cursor-pointer transition"
                                title="Remove asset"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>

                              {/* Label badge */}
                              <div className="absolute bottom-0 inset-x-0 bg-black/80 p-1 text-[9px] text-white truncate">
                                <p className="truncate font-semibold">{item.name}</p>
                                <p className="text-[8px] opacity-70">{(item.size / (1024 * 1024)).toFixed(2)} MB</p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div>
                    <span className="text-[10px] opacity-60 block mb-1">Or direct file/media URL (Cloudinary / CDN / hosted URL):</span>
                    <input
                      type="text"
                      placeholder="https://... or /uploads/..."
                      value={dispatchFileUrl}
                      onChange={(e) => setDispatchFileUrl(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              )}

              {/* Submit Dispatch Button */}
              <div className="pt-2">
                <button
                  type="button"
                  disabled={dispatchSending || !dispatchRecipientId}
                  onClick={() => void handleSendDispatch()}
                  className="w-full py-3 px-6 rounded-2xl bg-[#e5373f] hover:bg-[#d42d35] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-lg shadow-[#e5373f]/25 cursor-pointer"
                >
                  {dispatchSending ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Dispatching & Notifying Client...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      <span>Dispatch to Client Dashboard & Send Notification</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Sent Deliveries History Table */}
          <div className={cardClass}>
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4 pb-3 border-b border-white/10">
              <div>
                <h3 className="text-base font-bold">Dispatched Deliveries History ({adminDeliveries.length})</h3>
                <p className="text-xs opacity-60">Complete record of all files and communications sent to clients.</p>
              </div>
              <button
                type="button"
                onClick={() => void loadAdminDeliveries()}
                className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50' : 'border-white/15 bg-white/5 hover:bg-white/10 text-white'
                  }`}
              >
                Refresh List
              </button>
            </div>

            {adminDeliveriesLoading ? (
              <div className="py-12 text-center text-xs opacity-60">Loading dispatch history...</div>
            ) : adminDeliveries.length === 0 ? (
              <div className="py-12 text-center text-xs opacity-50">
                No deliveries dispatched yet. Select a user above to send files or messages.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 opacity-60 text-[10px] uppercase tracking-wider">
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Recipient</th>
                      <th className="py-2.5 px-3">Type</th>
                      <th className="py-2.5 px-3">Title</th>
                      <th className="py-2.5 px-3">Asset</th>
                      <th className="py-2.5 px-3">Client Status</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {adminDeliveries.map((del) => (
                      <tr key={del.id} className="hover:bg-white/[0.02] transition">
                        <td className="py-3 px-3 whitespace-nowrap opacity-75">
                          {new Date(del.createdAt).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </td>
                        <td className="py-3 px-3">
                          <span className="font-semibold block truncate max-w-[160px]">{del.recipientEmail}</span>
                          {del.recipientName && <span className="text-[10px] opacity-60 block truncate max-w-[160px]">{del.recipientName}</span>}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-white/10 text-slate-300">
                            {del.type}
                          </span>
                        </td>
                        <td className="py-3 px-3 max-w-[200px]">
                          <span className="font-medium truncate block">{del.title}</span>
                          {del.textMessage && <span className="text-[10px] opacity-60 truncate block">{del.textMessage}</span>}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {del.fileUrl ? (
                            <a
                              href={del.fileUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-400 hover:underline inline-flex items-center gap-1 font-semibold"
                            >
                              <Download className="w-3 h-3" />
                              <span>{del.fileName || 'View Asset'}</span>
                            </a>
                          ) : (
                            <span className="opacity-40">Text Only</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {del.readByUser ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                              Read by user
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#e5373f]/20 text-[#ff5252] border border-red-500/30">
                              Unread (Active Notification)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void handleDeleteDelivery(del.id)}
                            className="p-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/20 transition cursor-pointer"
                            title="Delete Delivery Record"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : adminRequestsTab === 'bin' ? (
        <div className="space-y-6">
          {/* Bin Header & Actions */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Trash2 className="w-5 h-5 text-red-500" />
                <h2 className="text-lg font-bold tracking-tight">Studio Recycle Bin</h2>
                <span className="rounded-full bg-red-500/20 px-2.5 py-0.5 text-[10px] font-bold text-red-400">
                  {binCount} Deleted Items
                </span>
              </div>
              <p className="text-xs opacity-60 mt-1">
                Deleted custom requests and client deliveries are stored here safely. You can restore them back to active workflows or permanently destroy them.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadBin()}
                className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold border transition ${isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/15 bg-white/5 text-white/70 hover:text-white'
                  }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${binLoading ? 'animate-spin' : ''}`} />
                <span>Refresh Bin</span>
              </button>

              <button
                type="button"
                disabled={binCount === 0}
                onClick={() => void handleEmptyBin()}
                className="flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold uppercase tracking-wider bg-red-600 hover:bg-red-500 text-white transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Empty Recycle Bin</span>
              </button>
            </div>
          </div>

          {binLoading ? (
            <div className="py-20 text-center text-xs opacity-50">
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-red-500 border-t-transparent mb-2" />
              Loading deleted items...
            </div>
          ) : binCount === 0 ? (
            <div className={`rounded-2xl border p-12 text-center ${isLight ? 'border-gray-200 bg-white text-gray-900 shadow-sm' : 'border-white/10 bg-white/[0.01]'
              }`}>
              <CheckCircle2 className="w-12 h-12 mx-auto mb-3 text-emerald-500 opacity-60" />
              <h3 className="text-base font-bold">Recycle Bin is Empty</h3>
              <p className="text-xs opacity-60 mt-1">
                There are no deleted custom requests, deliveries, or studio images in the trash.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Deleted User Uploads Section */}
              {binUploads.length > 0 && (
                <div className={`rounded-2xl border p-6 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'}`}>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-amber-400 mb-4 flex items-center gap-2">
                    <Camera className="w-4 h-4" />
                    <span>Deleted User Uploads ({binUploads.length})</span>
                  </h3>
                  <div className="space-y-3">
                    {binUploads.map((up) => {
                      const thumbUrl = up.remoteUrl || up.url || '';
                      return (
                        <div
                          key={up.id}
                          className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${isLight ? 'bg-gray-50 border-gray-200 text-gray-900' : 'bg-black/30 border-white/5 text-white'
                            }`}
                        >
                          <div className="flex items-center gap-3">
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={up.name || 'Deleted upload'}
                                className="w-14 h-18 object-cover rounded-lg border border-white/10 bg-black/40 shrink-0"
                                onError={(e) => {
                                  (e.currentTarget as HTMLElement).style.display = 'none';
                                }}
                              />
                            ) : (
                              <div className="w-14 h-18 rounded-lg border border-white/10 bg-black/40 flex items-center justify-center shrink-0 text-xl text-zinc-500">
                                
                              </div>
                            )}
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-xs">{up.name || 'User Upload'}</span>
                                <span className="px-2 py-0.5 rounded text-[9px] bg-amber-500/20 text-amber-300 font-semibold uppercase">
                                  {up.kind || 'upload'}
                                </span>
                                <span className="px-2 py-0.5 rounded text-[9px] bg-red-500/20 text-red-400 font-semibold uppercase">
                                  Deleted
                                </span>
                              </div>
                              <p className="text-[11px] opacity-70">
                                User: <span className="font-semibold">{up.userEmail || up.userId || 'Unknown'}</span>
                                {up.at ? `· Uploaded: ${new Date(up.at).toLocaleDateString()}` : ''}
                              </p>
                              {up.deletedAt && (
                                <p className="text-[10px] text-red-400">
                                  Moved to Bin: {new Date(up.deletedAt).toLocaleString()} {up.deletedBy ? `by ${up.deletedBy}` : ''}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleRestoreItem('upload', up.id)}
                              className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                              title="Restore upload back to user library"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePermanentlyDeleteItem('upload', up.id)}
                              className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                              title="Permanently erase forever from database and storage"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete Permanently</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Deleted Studio Images & Generations Section */}
              {binGenerations.length > 0 && (
                <div className={`rounded-2xl border p-6 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'}`}>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-[#E7CFA4] mb-4 flex items-center gap-2">
                    <Camera className="w-4 h-4" />
                    <span>Deleted Studio Images & Generations ({binGenerations.length})</span>
                  </h3>
                  <div className="space-y-3">
                    {binGenerations.map((gen) => {
                      const thumbUrl = gen.highResUrl || gen.url || gen.outputUrl || '';
                      return (
                        <div
                          key={gen.id}
                          className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${isLight ? 'bg-gray-50 border-gray-200 text-gray-900' : 'bg-black/30 border-white/5 text-white'
                            }`}
                        >
                          <div className="flex items-center gap-3">
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt="Deleted generation"
                                className="w-14 h-18 object-cover rounded-lg border border-white/10 bg-black/40 shrink-0"
                                onError={(e) => {
                                  (e.currentTarget as HTMLElement).style.display = 'none';
                                }}
                              />
                            ) : (
                              <div className="w-14 h-18 rounded-lg border border-white/10 bg-black/40 flex items-center justify-center shrink-0 text-xl text-zinc-500">
                                
                              </div>
                            )}
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-xs">{gen.cloth || 'Studio Fashion Render'}</span>
                                <span className="px-2 py-0.5 rounded text-[9px] bg-[#C9A468]/15 text-[#E7CFA4] font-semibold uppercase">
                                  {gen.type || 'image'}
                                </span>
                                <span className="px-2 py-0.5 rounded text-[9px] bg-emerald-500/20 text-emerald-300 font-semibold uppercase">
                                  1807 × 3000 px
                                </span>
                                <span className="px-2 py-0.5 rounded text-[9px] bg-red-500/20 text-red-400 font-semibold uppercase">
                                  Deleted
                                </span>
                              </div>
                              <p className="text-[11px] opacity-70">
                                User: <span className="font-semibold">{gen.userEmail || gen.userName || gen.userId}</span> &middot; Created: {new Date(gen.createdAt).toLocaleDateString()}
                              </p>
                              {gen.deletedAt && (
                                <p className="text-[10px] text-red-400">
                                  Moved to Bin: {new Date(gen.deletedAt).toLocaleString()} {gen.deletedBy ? `by ${gen.deletedBy}` : ''}
                                </p>
                              )}
                              {gen.prompt && (
                                <p className="text-xs italic opacity-80 mt-1 line-clamp-1 max-w-xl">"{gen.prompt}"</p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleRestoreItem('generation', gen.id)}
                              className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                              title="Restore back to active user My Sets gallery"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePermanentlyDeleteItem('generation', gen.id)}
                              className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                              title="Permanently erase forever from database and storage"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete Permanently</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {/* Deleted Custom Requests Section */}
              {binRequests.length > 0 && (
                <div className={`rounded-2xl border p-6 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'}`}>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-amber-500 mb-4 flex items-center gap-2">
                    <Inbox className="w-4 h-4" />
                    <span>Deleted Custom Requests ({binRequests.length})</span>
                  </h3>
                  <div className="space-y-3">
                    {binRequests.map((req) => (
                      <div
                        key={req.id}
                        className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${isLight ? 'bg-gray-50 border-gray-200 text-gray-900' : 'bg-black/30 border-white/5 text-white'
                          }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-xs">{req.clothName || 'Custom Request'}</span>
                            <span className="px-2 py-0.5 rounded text-[9px] bg-red-500/20 text-red-400 font-semibold uppercase">
                              Deleted
                            </span>
                          </div>
                          <p className="text-[11px] opacity-70">
                            Client: <span className="font-semibold">{req.userEmail}</span> &middot; Ordered: {new Date(req.createdAt).toLocaleDateString()}
                          </p>
                          {req.deletedAt && (
                            <p className="text-[10px] text-red-400">
                              Moved to Bin: {new Date(req.deletedAt).toLocaleString()} {req.deletedBy ? `by ${req.deletedBy}` : ''}
                            </p>
                          )}
                          {req.prompt && (
                            <p className="text-xs italic opacity-80 mt-1 line-clamp-1">"{req.prompt}"</p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleRestoreItem('request', req.id)}
                            className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                            title="Restore back to active received requests"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handlePermanentlyDeleteItem('request', req.id)}
                            className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                            title="Permanently erase forever"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete Permanently</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Deleted Admin Deliveries Section */}
              {binDeliveries.length > 0 && (
                <div className={`rounded-2xl border p-6 ${isLight ? 'bg-white border-gray-200' : 'bg-white/[0.02] border-white/10'}`}>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-blue-400 mb-4 flex items-center gap-2">
                    <Send className="w-4 h-4" />
                    <span>Deleted Deliveries & Dispatches ({binDeliveries.length})</span>
                  </h3>
                  <div className="space-y-3">
                    {binDeliveries.map((del) => (
                      <div
                        key={del.id}
                        className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${isLight ? 'bg-gray-50 border-gray-200 text-gray-900' : 'bg-black/30 border-white/5 text-white'
                          }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-xs">{del.title}</span>
                            <span className="px-2 py-0.5 rounded text-[9px] bg-blue-500/20 text-blue-300 font-semibold uppercase">
                              {del.type}
                            </span>
                            <span className="px-2 py-0.5 rounded text-[9px] bg-red-500/20 text-red-400 font-semibold uppercase">
                              Deleted
                            </span>
                          </div>
                          <p className="text-[11px] opacity-70">
                            Recipient: <span className="font-semibold">{del.recipientEmail}</span> &middot; Dispatched: {new Date(del.createdAt).toLocaleDateString()}
                          </p>
                          {del.deletedAt && (
                            <p className="text-[10px] text-red-400">
                              Moved to Bin: {new Date(del.deletedAt).toLocaleString()} {del.deletedBy ? `by ${del.deletedBy}` : ''}
                            </p>
                          )}
                          {del.textMessage && (
                            <p className="text-xs italic opacity-80 mt-1 line-clamp-1">"{del.textMessage}"</p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleRestoreItem('delivery', del.id)}
                            className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                            title="Restore back to active deliveries"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handlePermanentlyDeleteItem('delivery', del.id)}
                            className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer"
                            title="Permanently erase forever"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete Permanently</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );

  /* ---------------------------------------------------- TAB 3: REGISTERED USERS & CREDITS (WITH LOCK & DELETE) */
  const renderUsers = () => (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight">Registered User Accounts ({usersList.length} Total)</h2>
            <span className="rounded-full bg-[#2563EB] text-white border border-emerald-300 px-2.5 py-0.5 text-[10px] font-bold uppercase">
              {usersList.length} Accounts
            </span>
          </div>
          <p className="text-xs opacity-60">Manage client accounts, lock/unlock generation credits, change tiers, or delete accounts.</p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Search by email or name…"
            className={`rounded-full px-4 py-1.5 text-xs border focus:outline-none ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/20 bg-black/60 text-white'
              }`}
          />
          <button
            type="button"
            onClick={() => void loadUsers()}
            disabled={usersLoading}
            className={`flex items-center gap-1.5 rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${isLight ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100' : 'border-white/15 bg-white/5 text-white/70 hover:text-white'
              }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${usersLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Users</span>
          </button>
        </div>
      </div>

      {usersLoading ? (
        <div className="py-20 text-center text-sm opacity-50">Loading accounts…</div>
      ) : filteredUsers.length === 0 ? (
        <div className={`${cardClass} p-12 text-center opacity-40 text-sm`}>
          No registered accounts match your query.
        </div>
      ) : (
        <div className={`overflow-x-auto rounded-2xl border ${isLight ? 'border-[#C9A468]/35 bg-[#0793d2] shadow-md text-slate-900' : 'border-white/10 bg-white/[0.02]'}`}>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b text-[10px] font-semibold uppercase tracking-[0.16em] ${isLight ? 'border-[#C9A468]/35 bg-[#1E3028] text-slate-900 font-bold' : 'border-white/10 bg-white/5 text-white/50'}`}>
                <th className="py-4 px-6">User / Contact</th>
                <th className="py-4 px-3">Plan / Tier</th>
                <th className="py-4 px-3">Credits</th>
                <th className="py-4 px-3">Video Limit</th>
                <th className="py-4 px-3">Photoshoots (1=5 poses)</th>
                <th className="py-4 px-3">Feature Toggles</th>
                <th className="py-4 px-3">Tabs Access (User Panel)</th>
                <th className="py-4 px-3">Credit Lock</th>
                <th className="py-4 px-6 text-right">Individual Save & Delete</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${isLight ? 'divide-[#C9A468]/25' : 'divide-white/5'}`}>
              {filteredUsers.map((user) => {
                const edits = userRowEdits[user.id] || {};
                const currentTier = edits.tier ?? user.tier ?? 'free';
                const currentCredits = edits.credits !== undefined ? edits.credits : user.credits;
                const currentVideos = edits.maxVideos !== undefined ? edits.maxVideos : (user.maxVideos ?? 15);
                const currentModels = edits.maxModels !== undefined ? edits.maxModels : (user.maxModels ?? 50);
                const isLocked = edits.creditsLocked !== undefined ? edits.creditsLocked : Boolean(user.creditsLocked);
                const isSaving = Boolean(edits.saving);
                const isSaved = Boolean(edits.saved);

                return (
                  <tr key={user.id} className={`transition-colors ${isLight ? 'hover:bg-[#1E3028] text-slate-900' : 'hover:bg-white/[0.02]'}`}>
                    {/* User Info */}
                    <td className="py-4 px-6 font-medium">
                      <div className="font-semibold text-xs">{user.email}</div>
                      <div className="text-[11px] opacity-60 mt-0.5">
                        {user.name ? <strong className={isLight ? 'text-amber-950 font-bold' : 'text-amber-500 font-semibold'}>{user.name} · </strong> : ''}
                        {user.phone ? <span>{user.phone} · </span> : ''}
                        <span>Joined {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : 'Active'}</span>
                      </div>
                    </td>

                    {/* Tier selector */}
                    <td className="py-4 px-3">
                      <select
                        value={currentTier}
                        onChange={(e) => {
                          const newTier = e.target.value;
                          const isPaid = ['ondemand', 'pro', 'ultra'].includes(newTier);
                          const isTierUltra = newTier === 'ultra';
                          const autoFeatures = {
                            hd2k: false,
                            fivePose: isPaid,
                            video: isPaid,
                            customRequests: isTierUltra,
                          };
                          const autoVideos = newTier === 'ultra' ? 20 : newTier === 'pro' ? 4 : newTier === 'ondemand' ? 2 : 1;
                          const autoModels = newTier === 'ultra' ? 100 : newTier === 'pro' ? 60 : newTier === 'ondemand' ? 20 : 3;
                          setUserRowEdits((prev) => ({
                            ...prev,
                            [user.id]: {
                              ...(prev[user.id] || {}),
                              tier: newTier,
                              features: autoFeatures,
                              maxVideos: (prev[user.id]?.maxVideos ?? user.maxVideos ?? 0) < autoVideos ? autoVideos : (prev[user.id]?.maxVideos ?? user.maxVideos ?? autoVideos),
                              maxModels: (prev[user.id]?.maxModels ?? user.maxModels ?? 0) < autoModels ? autoModels : (prev[user.id]?.maxModels ?? user.maxModels ?? autoModels),
                            },
                          }));
                        }}
                        className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold uppercase tracking-wider border ${isLight ? 'border-[#C9A468]/35 bg-[#87b299] text-slate-900' : 'border-white/15 bg-black/60 text-white'
                          }`}
                      >
                        <option value="free">Starter ($0)</option>
                        <option value="ondemand">On-Demand ($49)</option>
                        <option value="pro">Pro Atelier ($120)</option>
                        <option value="ultra">Ultra ($149)</option>
                      </select>
                    </td>

                    {/* Credit Balance */}
                    <td className="py-4 px-3">
                      <input
                        type="number"
                        min="0"
                        value={currentCredits}
                        onChange={(e) =>
                          setUserRowEdits((prev) => ({
                            ...prev,
                            [user.id]: { ...(prev[user.id] || {}), credits: Number(e.target.value) },
                          }))
                        }
                        className={`w-20 rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${isLight ? 'border-[#C9A468]/35 bg-[#87b299] text-slate-900' : 'border-white/20 bg-black text-amber-400'
                          }`}
                      />
                    </td>

                    {/* Video Quota / Limit */}
                    <td className="py-4 px-3">
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          value={currentVideos}
                          onChange={(e) =>
                            setUserRowEdits((prev) => ({
                              ...prev,
                              [user.id]: { ...(prev[user.id] || {}), maxVideos: Number(e.target.value) },
                            }))
                          }
                          className={`w-16 rounded-lg border px-2 py-1 font-mono text-xs ${isLight ? 'border-[#C9A468]/35 bg-[#87b299] text-slate-900' : 'border-white/20 bg-black text-[#E7CFA4]'
                            }`}
                        />
                        <span className="text-[10px] opacity-40">({user.videosGenerated ?? 0} used)</span>
                      </div>
                    </td>

                    {/* Photoshoot Quota (1 photoshoot = 5 poses) */}
                    <td className="py-4 px-3">
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          value={currentModels}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value));
                            setUserRowEdits((prev) => ({
                              ...prev,
                              [user.id]: { ...(prev[user.id] || {}), maxModels: val, photoshoots: val },
                            }));
                          }}
                          className={`w-20 rounded-lg border px-2 py-1 font-mono text-xs ${isLight ? 'border-[#C9A468]/35 bg-[#87b299] text-slate-900' : 'border-white/20 bg-black text-cyan-400'
                            }`}
                        />
                        <span className="text-[10px] opacity-50 whitespace-nowrap">(= {currentModels * 6} poses)</span>
                      </div>
                    </td>

                    {/* Feature Toggles */}
                    <td className="py-4 px-3">
                      {(() => {
                        const isTierPaid = ['ondemand', 'pro', 'ultra'].includes(currentTier);
                        const isTierUltra = currentTier === 'ultra';
                        const currentFeatures = edits.features || {
                          hd2k: Boolean(user.features?.hd2k),
                          fivePose: Boolean(user.features?.fivePose || isTierPaid),
                          video: Boolean(user.features?.video || isTierPaid),
                          customRequests: Boolean(user.features?.customRequests || isTierUltra),
                          canViewAllAssets: Boolean((user.features as any)?.canViewAllAssets),
                        };
                        return (
                          <div className="flex flex-wrap gap-1 max-w-[170px]">
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...currentFeatures, hd2k: !currentFeatures.hd2k };
                                setUserRowEdits((prev) => ({
                                  ...prev,
                                  [user.id]: { ...(prev[user.id] || {}), features: next },
                                }));
                              }}
                              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase transition ${currentFeatures.hd2k
                                ? isLight ? 'bg-amber-100 text-amber-950 border border-amber-300 font-bold' : 'bg-amber-500/20 text-amber-500 border border-amber-500/40'
                                : isLight
                                  ? 'bg-[#2563EB]/20 text-white border border-[#2563EB]/60 hover:bg-[#1D4ED8]'
                                  : 'bg-white/5 text-white/60 border border-white/10'
                                }`}
                              title="Toggle 2K Ultra HD Generation"
                            >
                              2K {currentFeatures.hd2k ? 'On' : 'Off'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...currentFeatures, canViewAllAssets: !currentFeatures.canViewAllAssets };
                                setUserRowEdits((prev) => ({
                                  ...prev,
                                  [user.id]: { ...(prev[user.id] || {}), features: next },
                                }));
                              }}
                              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase transition ${currentFeatures.canViewAllAssets
                                ? isLight ? 'bg-[#2563EB] text-white border border-emerald-300 font-bold' : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                                : isLight
                                  ? 'bg-[#2563EB]/20 text-white border border-[#2563EB]/60 hover:bg-[#1D4ED8]'
                                  : 'bg-white/5 text-white/60 border border-white/10'
                                }`}
                              title="Grant access to view all platform uploads & generations"
                            >
                              All Assets {currentFeatures.canViewAllAssets ? 'On' : 'Off'}
                            </button>
                          </div>
                        );
                      })()}
                    </td>

                    {/* Tabs Access Control (User Panel) */}
                    <td className="py-4 px-3">
                      {(() => {
                        const allTabKeys = ['studio', 'color-swap', 'my-sets', 'description'];
                        const currentAllowed = edits.allowedTabs !== undefined
                          ? edits.allowedTabs
                          : (Array.isArray(user.allowedTabs) ? user.allowedTabs : allTabKeys);

                        const tabDefs = [
                          { id: 'studio', label: 'Canvas' },
                          { id: 'color-swap', label: 'ColorSwap' },
                          { id: 'my-sets', label: 'My Sets' },
                          { id: 'description', label: 'Description' },
                        ];

                        return (
                          <div className="flex flex-wrap gap-1 max-w-[210px]">
                            {tabDefs.map((t) => {
                              const isAllowed = currentAllowed.includes(t.id);
                              return (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => {
                                    const next = isAllowed
                                      ? currentAllowed.filter((x: string) => x !== t.id)
                                      : [...currentAllowed, t.id];
                                    setUserRowEdits((prev) => ({
                                      ...prev,
                                      [user.id]: { ...(prev[user.id] || {}), allowedTabs: next },
                                    }));
                                  }}
                                  className={`rounded px-1.5 py-0.5 text-[9px] font-semibold transition ${isAllowed
                                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                                    : isLight
                                      ? 'bg-[#2563EB] text-white border border-gray-300 line-through opacity-60'
                                      : 'bg-white/5 text-white/20 border border-white/10 line-through opacity-60'
                                    }`}
                                  title={`Toggle ${t.label} tab visibility for this user`}
                                >
                                  {t.label}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </td>

                    {/* Account Lock Status & Shared Credit Pool */}
                    <td className="py-4 px-3">
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setUserRowEdits((prev) => ({
                              ...prev,
                              [user.id]: { ...(prev[user.id] || {}), creditsLocked: !isLocked },
                            }))
                          }
                          className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider transition-colors ${isLocked
                            ? 'bg-red-500/10 border border-red-500/30 text-red-500 hover:bg-red-500 hover:text-white'
                            : 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 hover:bg-emerald-500 hover:text-white'
                            }`}
                        >
                          {isLocked ? 'Locked' : 'Active'}
                        </button>
                        <select
                          value={edits.creditOwnerId !== undefined ? edits.creditOwnerId : ((user as any).creditOwnerId || '')}
                          onChange={(e) =>
                            setUserRowEdits((prev) => ({
                              ...prev,
                              [user.id]: { ...(prev[user.id] || {}), creditOwnerId: e.target.value },
                            }))
                          }
                          title="Link this user to share a main account's credit balance"
                          className={`max-w-[140px] rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${isLight ? 'border-gray-300 bg-white text-gray-800' : 'border-white/15 bg-black/50 text-white/85'}`}
                        >
                          <option value="">Own credits</option>
                          {usersList
                            .filter((candidate) => candidate.id !== user.id && !(candidate as any).creditOwnerId)
                            .map((candidate) => (
                              <option key={candidate.id} value={candidate.id}>
                                Pool: {candidate.email}
                              </option>
                            ))}
                        </select>
                      </div>
                    </td>

                    {/* Individual Save & Delete */}
                    <td className="py-4 px-6 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveUserRow(user)}
                          disabled={isSaving}
                          className={`rounded-full px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider transition-all shadow-sm ${isSaved
                            ? 'bg-emerald-600 text-white'
                            : 'bg-[#e5373f] text-white hover:bg-[#d42d35]'
                            }`}
                          title="Save this user's credits, video quota, model quota, and lock status"
                        >
                          {isSaving ? 'Saving…' : isSaved ? 'Saved' : 'Save'}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDeleteUser(user.id, user.email)}
                          className="rounded-full border border-red-500/30 bg-red-500/10 p-2 text-red-600 hover:bg-red-600 hover:text-white transition-colors"
                          title="Permanently delete user account"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  /* ---------------------------------------------------- TAB: KEYS & SYSTEM SETTINGS */
  const renderSettings = () => (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold tracking-tight">System Keys & Studio Presets</h2>
        <p className="text-xs opacity-60">Configure render provider credentials, subscription plan prices, CDN buckets, and studio defaults.</p>
      </div>

      {/* Plan Pricing & Credit Quotas Editor */}
      {renderPlanPricingCard()}

      <div className="grid gap-6 md:grid-cols-2">
        {/* Global Bird Cursor Settings inside System Config */}
        <section className={`${cardClass} md:col-span-2`}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider opacity-75 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#2563EB]" />
                <span>Global Bird Cursor Control (All Users)</span>
              </h3>
              <p className="text-[11px] opacity-60 mt-0.5">
                Saved settings apply to all users, including new visitors.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {cursorStatus && (
                <span className={`text-xs font-semibold ${cursorStatus.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {cursorStatus.text}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setCursorDraft({ cursorSize: 96, followSpeed: 0.18, enabled: true });
                  setCursorStatus(null);
                }}
                className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50 text-slate-800' : 'border-white/15 bg-white/5 hover:bg-white/10 text-white'}`}
              >
                Reset
              </button>
              <button
                type="button"
                disabled={cursorSaving}
                onClick={async () => {
                  setCursorSaving(true);
                  setCursorStatus(null);
                  try {
                    const saved = await api.updateCursorSettings(cursorDraft);
                    setCursorDraft(saved);
                    setCursorStatus({ ok: true, text: '✓ Cursor settings saved for all users' });
                  } catch (err: any) {
                    setCursorStatus({ ok: false, text: err?.message || 'Failed to save cursor settings' });
                  } finally {
                    setCursorSaving(false);
                  }
                }}
                className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                {cursorSaving ? 'Saving…' : 'Save Cursor'}
              </button>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-3 items-center">
            <div className="flex items-center justify-between rounded-xl border border-white/10 px-3.5 py-2.5">
              <span className="text-xs font-semibold">Enable Bird Cursor</span>
              <button
                type="button"
                role="switch"
                aria-checked={cursorDraft.enabled}
                onClick={() => setCursorDraft((p) => ({ ...p, enabled: !p.enabled }))}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${cursorDraft.enabled ? 'bg-[#2563EB]' : isLight ? 'bg-gray-300' : 'bg-white/20'}`}
              >
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${cursorDraft.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
              </button>
            </div>
            <div className="rounded-xl border border-white/10 px-3.5 py-2">
              <div className="flex items-center justify-between text-xs font-semibold mb-1">
                <span>Size ({cursorDraft.cursorSize} px)</span>
                <input
                  type="number"
                  min={32}
                  max={256}
                  value={cursorDraft.cursorSize}
                  onChange={(e) => setCursorDraft((p) => ({ ...p, cursorSize: Math.min(256, Math.max(32, Number(e.target.value) || 32)) }))}
                  className={`w-16 rounded border px-1.5 py-0.5 text-xs font-mono text-right ${isLight ? 'border-gray-300 bg-white text-slate-900' : 'border-white/15 bg-black/50 text-white'}`}
                />
              </div>
              <input
                type="range"
                min={32}
                max={256}
                step={2}
                value={cursorDraft.cursorSize}
                onChange={(e) => setCursorDraft((p) => ({ ...p, cursorSize: Number(e.target.value) }))}
                className="w-full accent-[#2563EB] cursor-pointer"
              />
            </div>
            <div className="rounded-xl border border-white/10 px-3.5 py-2">
              <div className="flex items-center justify-between text-xs font-semibold mb-1">
                <span>Movement Speed</span>
                <span className="font-mono">{cursorDraft.followSpeed.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.5}
                step={0.01}
                value={cursorDraft.followSpeed}
                onChange={(e) => setCursorDraft((p) => ({ ...p, followSpeed: Number(e.target.value) }))}
                className="w-full accent-[#2563EB] cursor-pointer"
              />
            </div>
          </div>
        </section>

        {/* Render Provider Key */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Fashn.ai Render Key</h3>
            {pill(Boolean(settings?.apiKeySet), `Connected · ${settings?.apiKeyMasked}`, 'Not set')}
          </div>
          <input
            type="password"
            name="fashn_api_key_token"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={settings?.apiKeySet ? 'Paste a new key to replace existing' : 'fa-xxxxxxxxxxxxxxxx'}
            autoComplete="new-password"
            className={inputClass}
          />
          <p className="mt-2 text-[11px] leading-relaxed opacity-50">
            Starts with <code>fa-</code>. Stored securely on the server and used only for neural try-on.
          </p>
        </section>

        {/* Cloudinary Configuration */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Cloudinary (Upload Sets & CDN)</h3>
            {pill(Boolean(settings?.cloudinaryApiKeySet), `Linked · ${settings?.cloudinaryApiKeyMasked}`, 'Not set')}
          </div>
          <input
            value={cloudinaryCloudName}
            onChange={(e) => setCloudinaryCloudName(e.target.value)}
            placeholder="Cloud Name (e.g. pixeljadu)"
            autoComplete="off"
            className={inputClass}
          />
          <input
            type="password"
            value={cloudinaryApiKey}
            onChange={(e) => setCloudinaryApiKey(e.target.value)}
            placeholder={settings?.cloudinaryApiKeySet ? 'Paste new API Key to replace' : 'Cloudinary API Key'}
            autoComplete="off"
            className={`${inputClass} mt-2`}
          />
          <input
            type="password"
            value={cloudinaryApiSecret}
            onChange={(e) => setCloudinaryApiSecret(e.target.value)}
            placeholder={settings?.cloudinaryApiSecretSet ? 'Paste new API Secret to replace' : 'Cloudinary API Secret'}
            autoComplete="off"
            className={`${inputClass} mt-2`}
          />
        </section>

        {/* Database & Accounts Engine */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Accounts Storage Engine</h3>
            <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-[#2563EB] text-white border border-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {settings?.storage === 'mongodb' ? 'MongoDB Active' : 'Local File Active'}
            </span>
          </div>
          <input
            type="password"
            value={mongoUri}
            onChange={(e) => setMongoUri(e.target.value)}
            placeholder={
              settings?.mongoFromEnv
                ? 'Loaded from .env'
                : settings?.mongoSet
                  ? settings.mongoMasked
                  : 'mongodb+srv://user:password@cluster.mongodb.net'
            }
            autoComplete="off"
            className={inputClass}
          />
          <p className="mt-2 text-[11px] opacity-50">
            Leave blank to use local persistent storage <code>server/data/users.json</code> (always active).
          </p>
        </section>

        {/* Google OAuth */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Google One-Tap Sign-In</h3>
            {pill(Boolean(settings?.googleClientId), 'Configured', 'Disabled')}
          </div>
          <input
            value={googleClientId}
            onChange={(e) => setGoogleClientId(e.target.value)}
            placeholder="Client ID (e.g. 123...apps.googleusercontent.com)"
            autoComplete="off"
            className={inputClass}
          />
          <input
            type="password"
            value={googleClientSecret}
            onChange={(e) => setGoogleClientSecret(e.target.value)}
            placeholder={settings?.googleSecretSet ? 'Paste new secret to replace' : 'Client Secret (GOCSPX-...)'}
            autoComplete="off"
            className={`${inputClass} mt-2`}
          />
        </section>

        {/* ImgBB Hosting & Mirroring */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">ImgBB Image Hosting</h3>
            {pill(Boolean(settings?.imgbbSet), `Connected · ${settings?.imgbbMasked}`, 'Local Only')}
          </div>
          <div className="mt-3 flex gap-3">
            <input
              type="password"
              value={imgbbKey}
              onChange={(e) => setImgbbKey(e.target.value)}
              placeholder={settings?.imgbbSet ? 'Replace ImgBB Key' : 'ImgBB API Key'}
              autoComplete="off"
              className={inputClass}
            />
            {host && (
              <button
                type="button"
                disabled={syncing || host.running}
                onClick={async () => {
                  setSyncing(true);
                  try {
                    await api.startHostSync();
                    await loadHost();
                  } finally {
                    setSyncing(false);
                  }
                }}
                className="rounded-xl border border-white/20 bg-white/5 px-4 py-2 text-xs font-semibold hover:bg-white hover:text-gray-900 disabled:opacity-40 transition-colors"
              >
                {host.running || syncing ? 'Syncing Images…' : 'Sync to ImgBB'}
              </button>
            )}
          </div>
        </section>

        {/* Brevo Email Service (Primary OTP Delivery Engine) */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Brevo (Sendinblue) Email Engine (Primary OTP)</h3>
            {pill(Boolean(settings?.brevoApiKeySet), `Active · ${settings?.brevoApiKeyMasked || 'Brevo Active'}`, 'Brevo Active')}
          </div>
          <input
            type="password"
            value={brevoApiKey}
            onChange={(e) => setBrevoApiKey(e.target.value)}
            placeholder={settings?.brevoApiKeySet ? 'Paste new Brevo API key to replace' : 'xkeysib-xxxxxxxxxxxxxxxx'}
            autoComplete="off"
            className={inputClass}
          />
          <div className={`mt-3 p-3 rounded-xl border ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-white/[0.03]'}`}>
            <div className="flex items-center justify-between">
              <span className={`text-[11px] font-semibold ${isLight ? 'text-gray-700' : 'text-white/70'}`}>Master Admin Email:</span>
              <span className={`text-[11px] font-mono font-bold ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>{access?.email || me?.email || 'Configured on server'}</span>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={testEmailBusy}
              onClick={handleTestEmail}
              className="px-4 py-2 rounded-xl text-xs font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-500 text-white transition disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer shadow-sm"
            >
              {testEmailBusy ? 'Sending test email…' : 'Send test email to admin'}
            </button>
            <p className="text-[10px] text-white/40">Sends live OTP test to configured admin email</p>
          </div>
          {testEmailMsg && (
            <div className={`mt-3 p-3 rounded-xl text-xs font-semibold ${testEmailMsg.ok ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400' : 'bg-red-500/10 border border-red-500/30 text-red-400'}`}>
              {testEmailMsg.text}
            </div>
          )}
          <p className="mt-2 text-[11px] leading-relaxed opacity-50">
            Important: In Brevo Security Settings under "Authorized IP addresses", ensure <b>Deactivate for API keys</b> is clicked so cloud deployments are not IP-blocked. Check Spam / Promotions folder in Gmail.
          </p>
        </section>

        {/* Resend Email Configuration */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Resend.com Email Service (Fallback)</h3>
            {pill(Boolean(settings?.resendApiKeySet), `Active · ${settings?.resendApiKeyMasked}`, 'Default Key Active')}
          </div>
          <input
            type="password"
            value={resendApiKey}
            onChange={(e) => setResendApiKey(e.target.value)}
            placeholder={settings?.resendApiKeySet ? 'Paste new Resend API key to replace' : 're_xxxxxxxxxxxxxxxx'}
            autoComplete="off"
            className={inputClass}
          />
          <div className="mt-2">
            <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Verified Sender Email / Domain</label>
            <input
              type="text"
              value={resendFromEmail}
              onChange={(e) => setResendFromEmail(e.target.value)}
              placeholder="e.g. PixelJadu AI Studio <support@yourdomain.com>"
              autoComplete="off"
              className={`${inputClass} mt-1`}
            />
          </div>
          <p className="mt-2 text-[11px] leading-relaxed opacity-50">
            Powered by Resend. Delivers 6-digit cryptographic verification codes with 3-minute strict TTL and 24h brute-force protection.
          </p>
        </section>

        {/* Security & 2FA Toggle */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Admin 2-Factor Authentication (2FA)</h3>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${admin2faEnabled ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-gray-100 text-gray-800 border border-gray-300'
              }`}>
              {admin2faEnabled ? '2FA Enforced' : '2FA Disabled (Direct Password)'}
            </span>
          </div>
          <div className="mt-4 flex items-center justify-between p-3.5 rounded-2xl border border-white/10 bg-black/40">
            <div>
              <p className="text-xs font-bold">Require Email OTP for Admin Login</p>
              <p className="text-[11px] opacity-50 mt-0.5 max-w-sm">
                When enabled, administrator requires email OTP verification code. When disabled, valid password unlocks the console immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAdmin2faEnabled(!admin2faEnabled)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${admin2faEnabled ? 'bg-[#e5373f]' : 'bg-white/20'
                }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${admin2faEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
              />
            </button>
          </div>
        </section>

        {/* Developer Profile & Contact Settings (/about & /contact) */}
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Developer Profile & Contact Settings</h3>
              <p className="text-[11px] opacity-40">Directly updates /about and /contact pages</p>
            </div>
            {pill(Boolean(devProfile.name), 'Customized Profile', 'Default')}
          </div>
          <div className="mt-4 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Developer Name</label>
                <input
                  type="text"
                  value={devProfile.name}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="Pawan Kumar"
                  className={`${inputClass} mt-1`}
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">College / Institution</label>
                <input
                  type="text"
                  value={devProfile.college}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, college: e.target.value }))}
                  placeholder="ARSD College, University of Delhi"
                  className={`${inputClass} mt-1`}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Degree</label>
                <input
                  type="text"
                  value={devProfile.degree}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, degree: e.target.value }))}
                  placeholder="B.Sc. Computer Science"
                  className={`${inputClass} mt-1`}
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Year / Classification</label>
                <input
                  type="text"
                  value={devProfile.year}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, year: e.target.value }))}
                  placeholder="3rd Year Student"
                  className={`${inputClass} mt-1`}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Official Email (Contact &amp; About)</label>
                <input
                  type="email"
                  value={devProfile.email}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, email: e.target.value }))}
                  placeholder="support@pixeljadu.live"
                  className={`${inputClass} mt-1`}
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Official Mobile / WhatsApp Number</label>
                <input
                  type="text"
                  value={devProfile.mobile}
                  onChange={(e) => setDevProfile((prev) => ({ ...prev, mobile: e.target.value }))}
                  placeholder="10-digit WhatsApp number"
                  className={`${inputClass} mt-1 font-mono`}
                />
              </div>
            </div>

            <div className="rounded-2xl border p-4 bg-black/20">
              <label className="text-[10px] uppercase font-bold tracking-wider opacity-60 block mb-2">
                Developer Profile Picture &amp; Avatar Adjustment
              </label>
              <input
                ref={devPhotoFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={handleDevPhotoFile}
              />
              <div className="flex flex-col sm:flex-row items-center gap-4">
                <div className="relative group shrink-0">
                  {devProfile.avatar ? (
                    <img
                      src={devProfile.avatar}
                      alt="Developer preview"
                      className="w-24 h-24 rounded-2xl object-cover border-2 border-amber-500 shadow-xl"
                    />
                  ) : (
                    <div className="w-24 h-24 rounded-2xl bg-black/40 border-2 border-dashed border-white/20 flex flex-col items-center justify-center text-xs opacity-50">
                      <span>No Photo</span>
                    </div>
                  )}
                  {devProfile.avatar && (
                    <button
                      type="button"
                      onClick={() => {
                        setDevProfile((prev) => ({ ...prev, avatar: '' }));
                        setDeveloperImageUrl('');
                      }}
                      className="absolute -top-2 -right-2 bg-red-600 text-white rounded-full p-1 text-[10px] shadow hover:bg-red-500"
                      title="Remove Photo"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="flex-1 space-y-2 w-full">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => devPhotoFileRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white px-4 py-2 text-xs font-semibold shadow-sm transition"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>Choose photo</span>
                    </button>
                    {devProfile.avatar && (
                      <span className="text-[11px] text-emerald-400 font-medium">Photo loaded</span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={devProfile.avatar}
                    onChange={(e) => {
                      setDevProfile((prev) => ({ ...prev, avatar: e.target.value }));
                      setDeveloperImageUrl(e.target.value);
                    }}
                    placeholder="Or paste external image URL / data URL here"
                    className={`${inputClass} text-xs`}
                  />
                  <p className="text-[10px] opacity-40">
                    This photo will be displayed prominently on the /about and /contact pages and in the admin console.
                  </p>
                </div>
              </div>
            </div>

            <div>
              <label className="text-[10px] uppercase font-bold tracking-wider opacity-50">Bio / About Studio Story</label>
              <textarea
                rows={3}
                value={devProfile.bio}
                onChange={(e) => setDevProfile((prev) => ({ ...prev, bio: e.target.value }))}
                placeholder="Story of the developer and the studio..."
                className={`mt-1 w-full rounded-2xl border p-3 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                  }`}
              />
            </div>

            <div className="pt-2 flex items-center justify-between">
              {devProfile.avatar ? (
                <div className="flex items-center gap-3">
                  <img
                    src={devProfile.avatar}
                    alt="Developer preview"
                    className="w-10 h-10 rounded-full object-cover border border-amber-500"
                  />
                  <span className="text-xs font-semibold">{devProfile.name}</span>
                </div>
              ) : <div />}

              <button
                type="button"
                onClick={() => void saveDeveloperProfile()}
                disabled={savingProfile}
                className="rounded-full bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2 text-xs font-semibold uppercase tracking-wider transition shadow-sm"
              >
                {savingProfile ? 'Saving…' : profileSaved ? 'Profile saved' : 'Save profile'}
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Studio Defaults */}
      <section className={cardClass}>
        <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Customer Studio Presets</h3>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <div>
            <label className="text-[11px] uppercase tracking-wider opacity-60">Default Prompt / Instructions</label>
            <textarea
              value={defaultPrompt}
              onChange={(e) => setDefaultPrompt(e.target.value)}
              rows={3}
              placeholder="Used when visitor leaves instructions blank"
              className={`mt-2 w-full rounded-2xl border p-3 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                }`}
            />
          </div>

          <div className="space-y-4">
            <div>
              <label className="text-[11px] uppercase tracking-wider opacity-60">Default Model</label>
              <select
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className={`mt-2 w-full rounded-xl border px-3 py-2.5 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                  }`}
              >
                <option value="">No default — visitor selects model</option>
                {categories.map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {group.category} / {item.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div className="flex gap-4">
              <label className="flex-1 text-[11px] uppercase tracking-wider opacity-60">
                Default Resolution
                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                  className={`mt-1.5 w-full rounded-xl border px-3 py-2 text-xs ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                    }`}
                >
                  <option value="1k">1k (Standard)</option>
                  <option value="2k">2k (Ultra HD)</option>
                  <option value="4k">4k (Master)</option>
                </select>
              </label>

              <label className="flex-1 text-[11px] uppercase tracking-wider opacity-60">
                Quality Mode
                <select
                  value={generationMode}
                  onChange={(e) => setGenerationMode(e.target.value)}
                  className={`mt-1.5 w-full rounded-xl border px-3 py-2 text-xs ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                    }`}
                >
                  <option value="balanced">Balanced (Fast & Production Stable)</option>
                </select>
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* Google Gemini AI Description Settings */}
      <section className={cardClass}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/10 text-sky-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider opacity-90">Google Gemini AI Description Settings</h3>
              <p className="text-[11px] opacity-50">Powers the customer "AI Description"Studio tab with multimodal product descriptions</p>
            </div>
          </div>
          {pill(Boolean((settings as any)?.googleApiKeySet || googleApiKey), 'Key Active', 'No Key (System Key Used)')}
        </div>

        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <div>
            <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">Google Gemini API Key</label>
            <input
              type="password"
              value={googleApiKey}
              onChange={(e) => setGoogleApiKey(e.target.value)}
              placeholder={(settings as any)?.googleApiKeySet ? `Configured (${(settings as any)?.googleApiKeyMasked || '••••••••'}) — paste new key to update` : 'AIzaSy... (Google AI Studio Key)'}
              autoComplete="off"
              className={inputClass}
            />
            <p className="mt-1.5 text-[10px] opacity-40">
              Get an API key from Google AI Studio (aistudio.google.com). Powers AI catalog descriptions across the studio.
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">Default Description System Prompt</label>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  setStatus('');
                  try {
                    await api.saveAdminSettings({ descriptionPrompt: descriptionPrompt.trim() });
                    setStatus('✓ Saved successfully: Description Default Prompt');
                    setTimeout(() => setStatus(''), 4500);
                  } catch (err: any) {
                    setStatus(`Error: ${err?.message || 'Failed to save prompt'}`);
                  } finally {
                    setSaving(false);
                  }
                }}
                className="px-3 py-1 rounded-lg text-[10px] font-semibold uppercase tracking-wider bg-[#C9A468] hover:bg-[#b59156] text-[#1A1408] transition disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Saving…' : 'Save Prompt'}
              </button>
            </div>
            <textarea
              value={descriptionPrompt}
              onChange={(e) => setDescriptionPrompt(e.target.value)}
              rows={4}
              placeholder="System prompt given to Gemini when generating sportswear product descriptions..."
              className={`mt-1.5 w-full rounded-xl border p-3 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                }`}
            />
            <p className="mt-1.5 text-[10px] opacity-40">
              Admin-controlled base prompt for all e-commerce garment descriptions. Users can customize this prompt directly in their Description Studio.
            </p>
          </div>
        </div>
      </section>

      {/* Website Header Navigation Visibility (All Visitors) */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Website Header Elements (All Visitors)</h3>
            <p className="text-[11px] opacity-55 mt-0.5">
              Choose which navigation links and CTA buttons are visible in the website header for everyone.
            </p>
          </div>
          <button
            type="button"
            disabled={savingHeaderLinks}
            onClick={async () => {
              setSavingHeaderLinks(true);
              try {
                await api.saveAdminSettings({ headerLinks });
                setStatus('✓ Website header visibility updated for all visitors.');
                setTimeout(() => setStatus(''), 4000);
              } catch (err: any) {
                alert(err?.message || 'Failed to save header settings.');
              } finally {
                setSavingHeaderLinks(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-xs font-semibold uppercase tracking-wider bg-[#C9A468] hover:bg-[#b59156] text-[#1A1408] transition disabled:opacity-50 cursor-pointer shadow-sm"
          >
            {savingHeaderLinks ? 'Saving…' : 'Save Header Visibility'}
          </button>
        </div>
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[
            { key: 'home', label: 'Home' },
            { key: 'design', label: 'Design' },
            { key: 'pricing', label: 'Pricing' },
            { key: 'about', label: 'About' },
            { key: 'contact', label: 'Contact' },
            { key: 'terms', label: 'Terms' },
            { key: 'startDesign', label: 'Start design CTA' },
          ].map((item) => {
            const checked = headerLinks[item.key] !== false;
            return (
              <label
                key={item.key}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium cursor-pointer transition ${
                  checked
                    ? 'border-[#C9A468]/60 bg-[#C9A468]/15 text-[#f5f0e7]'
                    : 'border-white/10 bg-black/20 text-white/50'
                }`}
              >
                <span>{item.label}</span>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setHeaderLinks((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                  className="h-4 w-4 accent-[#C9A468] cursor-pointer"
                />
              </label>
            );
          })}
        </div>
      </section>

      {/* Feature Control moved to dedicated nav tab */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Feature &amp; Visibility Controls</h3>
            <p className="text-[11px] opacity-55 mt-0.5">
              Global user tab visibility, My Set sub-tabs, and Studio feature toggles are centralized in the Feature Control tab.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('features')}
            className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-2 text-xs font-bold transition cursor-pointer"
          >
            Open Feature Control
          </button>
        </div>
      </section>

      {/* Floating Save Action Bar */}
      <div className={`sticky bottom-6 z-30 flex items-center justify-between rounded-2xl border px-6 py-3.5 shadow-2xl backdrop-blur-md ${isLight ? 'border-gray-300 bg-white/95' : 'border-white/15 bg-[#0e0e13]/95'
        }`}>
        <span className={`text-xs font-medium ${status.startsWith('Error:') ? 'text-red-400' : status.startsWith('✓') ? 'text-emerald-400' : 'opacity-60'}`}>
          {status || 'Saves all keys, CDN configs, and defaults in one unified request.'}
        </span>
        <button
          type="button"
          onClick={() => void saveSettings()}
          disabled={saving}
          className="rounded-full bg-[#e5373f] px-7 py-2.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-[#d42d35] disabled:opacity-50 transition-colors shadow-md"
        >
          {saving ? 'Saving System…' : 'Save All Settings'}
        </button>
      </div>
    </div>
  );

  /* ---------------------------------------------------- TAB: FEATURE CONTROL */
  const renderFeatureControls = () => {
    const selectedUser = selectedFeatureTarget !== 'global'
      ? usersList.find((u) => u.id === selectedFeatureTarget) || null
      : null;

    return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-[#2563EB]" />
            <span>Feature Control</span>
          </h2>
          <p className="text-xs opacity-60">
            Control Studio tabs, My Set sub-tabs, and studio tools globally for all users or per individual user.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] font-semibold opacity-70">Target:</label>
          <select
            value={selectedFeatureTarget}
            onChange={(e) => {
              const target = e.target.value;
              setSelectedFeatureTarget(target);
              setFeatureControlsStatus(null);
              if (target === 'global') {
                setFeatureControls((settings?.featureControls as FeatureControls) || DEFAULT_FEATURE_CONTROLS);
                setGlobalAllowedTabs(['studio', 'color-swap', 'my-sets', 'description']);
              } else {
                const u = usersList.find((x) => x.id === target);
                if (u) {
                  setFeatureControls((u as any).featureControls || (settings?.featureControls as FeatureControls) || DEFAULT_FEATURE_CONTROLS);
                  setGlobalAllowedTabs(Array.isArray(u.allowedTabs) ? u.allowedTabs : ['studio', 'color-swap', 'my-sets', 'description']);
                }
              }
            }}
            className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${isLight ? 'border-gray-300 bg-white text-slate-900' : 'border-white/15 bg-black/50 text-white'}`}
          >
            <option value="global">Global (All Existing &amp; Upcoming Users)</option>
            {usersList.map((u) => (
              <option key={u.id} value={u.id}>
                {u.email} ({u.name || 'User'})
              </option>
            ))}
          </select>
          {selectedUser && (
            <button
              type="button"
              disabled={savingFeatureControls}
              onClick={async () => {
                setSavingFeatureControls(true);
                setFeatureControlsStatus(null);
                try {
                  await api.adminSaveUser(selectedUser.id, { featureControls: null });
                  setUsersList((prev) => prev.map((u) => (u.id === selectedUser.id ? { ...u, featureControls: null } : u)));
                  setFeatureControls((settings?.featureControls as FeatureControls) || DEFAULT_FEATURE_CONTROLS);
                  setFeatureControlsStatus({ ok: true, text: '✓ Reset to global defaults' });
                } catch (err: any) {
                  setFeatureControlsStatus({ ok: false, text: err?.message || 'Reset failed' });
                } finally {
                  setSavingFeatureControls(false);
                }
              }}
              className="rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer"
            >
              Reset User to Global
            </button>
          )}
        </div>
      </div>

      {/* Tab Visibility (Global or Selected User) */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">
              {selectedUser ? `Tab Visibility for ${selectedUser.email}` : 'Global User Tab Visibility'}
            </h3>
            <p className="text-[11px] opacity-55 mt-0.5">
              {selectedUser
                ? 'Choose which Studio tabs are visible for this specific user.'
                : 'Choose which Studio tabs are visible to all existing and upcoming users.'}
            </p>
          </div>
          <button
            type="button"
            disabled={savingGlobalTabs}
            onClick={async () => {
              setSavingGlobalTabs(true);
              try {
                if (selectedUser) {
                  await api.adminSaveUser(selectedUser.id, { allowedTabs: globalAllowedTabs });
                  setUsersList((prev) => prev.map((u) => (u.id === selectedUser.id ? { ...u, allowedTabs: globalAllowedTabs } : u)));
                  alert(`Tab visibility saved for ${selectedUser.email}!`);
                } else {
                  await api.adminSaveTabVisibility(globalAllowedTabs, true);
                  setUsersList((prev) => prev.map((u) => ({ ...u, allowedTabs: globalAllowedTabs })));
                  alert('Global tab visibility saved and applied to all existing & upcoming users!');
                }
              } catch (err: any) {
                alert(err?.message || 'Failed to save tab visibility.');
              } finally {
                setSavingGlobalTabs(false);
              }
            }}
            className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50"
          >
            {savingGlobalTabs ? 'Applying…' : selectedUser ? 'Save for User' : 'Apply to All Users'}
          </button>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {[
            { id: 'studio', label: 'Studio Canvas' },
            { id: 'color-swap', label: 'Color Swap' },
            { id: 'my-sets', label: 'My Sets' },
            { id: 'description', label: 'AI Description' },
          ].map((t) => {
            const active = globalAllowedTabs.includes(t.id);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() =>
                  setGlobalAllowedTabs((prev) =>
                    prev.includes(t.id) ? prev.filter((x) => x !== t.id) : [...prev, t.id]
                  )
                }
                className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${active
                  ? 'border-[#2563EB]/60 bg-[#2563EB]/15 text-[#2563EB]'
                  : isLight
                    ? 'border-gray-300 bg-gray-100 text-gray-500 line-through'
                    : 'border-white/10 bg-white/5 text-white/35 line-through'
                  }`}
              >
                {active ? '✓ ' : ''}{t.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Feature & My Set Sub-tab Controls for All Users */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">My Set Sub-tabs &amp; Studio Features</h3>
            <p className="text-[11px] opacity-55 mt-0.5">
              Enable or disable all 6 My Set sub-tabs and all studio features for every current and upcoming user.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {featureControlsStatus && (
              <span className={`text-[11px] font-medium ${featureControlsStatus.ok ? 'text-emerald-500' : 'text-red-400'}`}>
                {featureControlsStatus.text}
              </span>
            )}
            <button
              type="button"
              disabled={savingFeatureControls}
              onClick={async () => {
                setSavingFeatureControls(true);
                setFeatureControlsStatus(null);
                try {
                  if (selectedUser) {
                    await api.adminSaveUser(selectedUser.id, { featureControls });
                    setUsersList((prev) => prev.map((u) => (u.id === selectedUser.id ? { ...u, featureControls } : u)));
                    setFeatureControlsStatus({ ok: true, text: `✓ Saved for ${selectedUser.email}` });
                  } else {
                    await api.saveAdminSettings({ featureControls });
                    setSettings((prev) => (prev ? { ...prev, featureControls } : prev));
                    setFeatureControlsStatus({ ok: true, text: '✓ Global controls saved' });
                  }
                  setTimeout(() => setFeatureControlsStatus(null), 3500);
                } catch (err: any) {
                  setFeatureControlsStatus({ ok: false, text: err?.message || 'Failed to save controls' });
                } finally {
                  setSavingFeatureControls(false);
                }
              }}
              className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              {savingFeatureControls ? 'Saving…' : selectedUser ? 'Save for User' : 'Save Global Controls'}
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider opacity-55 mb-2.5">My Set Sub-tabs (6)</p>
            <div className="space-y-2">
              {([
                { key: 'generated', label: 'Generated' },
                { key: 'edited', label: 'Edited' },
                { key: 'ready', label: 'Ready to Upload' },
                { key: 'sets', label: 'Uploaded Sets' },
                { key: 'tempUploads', label: 'Temp Uploads' },
                { key: 'bin', label: 'Recycle Bin' },
              ] as const).map((item) => {
                const enabled = featureControls.mySetTabs[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() =>
                      setFeatureControls((prev) => ({
                        ...prev,
                        mySetTabs: { ...prev.mySetTabs, [item.key]: !prev.mySetTabs[item.key] },
                      }))
                    }
                    className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-medium transition cursor-pointer ${isLight ? 'border-gray-200 bg-white hover:bg-gray-50' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'
                      }`}
                  >
                    <span>{item.label}</span>
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${enabled ? 'bg-[#2563EB]' : isLight ? 'bg-gray-300' : 'bg-white/20'
                        }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider opacity-55 mb-2.5">Studio Features (8)</p>
            <div className="space-y-2">
              {([
                { key: 'hdLogo', label: 'HD Logo Studio' },
                { key: 'eraser', label: 'Magic Eraser' },
                { key: 'aiDesc', label: 'AI Description' },
                { key: 'crop', label: 'Crop & Resize' },
                { key: 'dropLink', label: 'Public Drop Link' },
                { key: 'colorSwap', label: 'Color Swap' },
                { key: 'angleMemory', label: 'Angle Memory Presets' },
                { key: 'liveHelp', label: 'Live Help (Co-Browse)' },
              ] as const).map((item) => {
                const enabled = featureControls.features[item.key] !== false;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() =>
                      setFeatureControls((prev) => ({
                        ...prev,
                        features: { ...prev.features, [item.key]: !(prev.features[item.key] !== false) },
                      }))
                    }
                    className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-medium transition cursor-pointer ${isLight ? 'border-gray-200 bg-white hover:bg-gray-50' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'
                      }`}
                  >
                    <span>{item.label}</span>
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${enabled ? 'bg-[#2563EB]' : isLight ? 'bg-gray-300' : 'bg-white/20'
                        }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Per-user My Set Visibility Note */}
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Per-User My Set Visibility (canViewAllAssets)</h3>
            <p className="text-[11px] opacity-65 mt-0.5">
              By default, each user only sees their own My Set assets. To grant a specific user permission to view all assets, toggle <strong>All Assets</strong> on their row in Users &amp; Credits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className="rounded-xl border border-[#2563EB] bg-[#2563EB]/10 hover:bg-[#2563EB] text-[#2563EB] hover:text-white px-4 py-2 text-xs font-bold transition cursor-pointer"
          >
            Manage in Users &amp; Credits
          </button>
        </div>
      </section>
    </div>
    );
  };

  /* ---------------------------------------------------- TAB: CURSOR SETTINGS */
  const renderCursorSettings = () => (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-[#2563EB]" />
            <span>Cursor Settings</span>
          </h2>
          <p className="text-xs opacity-65 mt-0.5">
            Saved settings apply to all users, including new visitors.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {cursorStatus && (
            <span className={`text-xs font-semibold ${cursorStatus.ok ? 'text-emerald-400' : 'text-red-400'}`}>
              {cursorStatus.text}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setCursorDraft({ cursorSize: 96, followSpeed: 0.18, enabled: true });
              setCursorStatus(null);
            }}
            className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50 text-slate-800' : 'border-white/15 bg-white/5 hover:bg-white/10 text-white'}`}
          >
            Reset to Defaults
          </button>
          <button
            type="button"
            disabled={cursorSaving}
            onClick={async () => {
              setCursorSaving(true);
              setCursorStatus(null);
              try {
                const saved = await api.updateCursorSettings(cursorDraft);
                setCursorDraft(saved);
                setCursorStatus({ ok: true, text: '✓ Cursor settings saved for all users' });
              } catch (err: any) {
                setCursorStatus({ ok: false, text: err?.message || 'Failed to save cursor settings' });
              } finally {
                setCursorSaving(false);
              }
            }}
            className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50"
          >
            {cursorSaving ? 'Saving…' : 'Save Cursor Settings'}
          </button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className={`${cardClass} space-y-5`}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold">Enable Bird Cursor</p>
              <p className="text-[11px] opacity-60">Show animated PixelJadu bird cursor on desktop devices.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={cursorDraft.enabled}
              onClick={() => setCursorDraft((p) => ({ ...p, enabled: !p.enabled }))}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${cursorDraft.enabled ? 'bg-[#2563EB]' : isLight ? 'bg-gray-300' : 'bg-white/20'}`}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${cursorDraft.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold">Cursor Size (32 – 256 px)</label>
              <input
                type="number"
                min={32}
                max={256}
                value={cursorDraft.cursorSize}
                onChange={(e) => setCursorDraft((p) => ({ ...p, cursorSize: Math.min(256, Math.max(32, Number(e.target.value) || 32)) }))}
                className={`w-20 rounded-lg border px-2 py-1 text-xs font-mono text-right ${isLight ? 'border-gray-300 bg-white text-slate-900' : 'border-white/15 bg-black/50 text-white'}`}
              />
            </div>
            <input
              type="range"
              min={32}
              max={256}
              step={2}
              value={cursorDraft.cursorSize}
              onChange={(e) => setCursorDraft((p) => ({ ...p, cursorSize: Number(e.target.value) }))}
              className="w-full accent-[#2563EB] cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold">Movement Speed (Slow → Fast)</label>
              <span className="text-xs font-mono opacity-80">{cursorDraft.followSpeed.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.05}
              max={0.5}
              step={0.01}
              value={cursorDraft.followSpeed}
              onChange={(e) => setCursorDraft((p) => ({ ...p, followSpeed: Number(e.target.value) }))}
              className="w-full accent-[#2563EB] cursor-pointer"
            />
            <div className="flex justify-between text-[10px] opacity-55 mt-1">
              <span>Slow (0.05)</span>
              <span>Default (0.18)</span>
              <span>Fast (0.50)</span>
            </div>
          </div>
        </section>

        <section className={cardClass}>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">Live Preview (Unsaved Values)</h3>
            <span className="text-[11px] opacity-60">Move or click inside box</span>
          </div>
          <div
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const nx = e.clientX - rect.left;
              const ny = e.clientY - rect.top;
              setCursorPreviewPos((prev) => ({
                x: prev.x + (nx - prev.x) * cursorDraft.followSpeed,
                y: prev.y + (ny - prev.y) * cursorDraft.followSpeed,
                tilt: Math.max(-22, Math.min(22, (nx - prev.x) * 0.45)),
              }));
            }}
            onMouseDown={() => {
              if (cursorPreviewTimerRef.current) window.clearTimeout(cursorPreviewTimerRef.current);
              setCursorPreviewClick(true);
              cursorPreviewTimerRef.current = window.setTimeout(() => setCursorPreviewClick(false), 3000);
            }}
            className="relative h-64 w-full overflow-hidden rounded-xl border border-white/15 bg-black/40 select-none cursor-crosshair"
          >
            {cursorDraft.enabled ? (
              <img
                src={cursorPreviewClick ? `/assets/click.webp?t=${cursorPreviewPos.x.toFixed(0)}` : '/assets/idle.webp'}
                alt="Bird cursor preview"
                style={{
                  width: `${cursorDraft.cursorSize}px`,
                  height: `${cursorDraft.cursorSize}px`,
                  transform: `translate3d(${cursorPreviewPos.x - cursorDraft.cursorSize / 2}px, ${cursorPreviewPos.y - cursorDraft.cursorSize / 2}px, 0) rotate(${cursorPreviewPos.tilt.toFixed(1)}deg)`,
                }}
                className="pointer-events-none absolute top-0 left-0 object-contain"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs opacity-60">
                Cursor disabled — standard OS cursor active
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );

  /* ---------------------------------------------------- TAB 6: MODEL LIBRARY */
  const renderModels = () => {
    const availableCategories = Array.from(
      new Set(['Summer', 'Winter', ...categories.map((c) => c.category)])
    );

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Studio Model Library</h2>
            <p className="text-xs opacity-60">
              Upload custom models, create new categories, and manage live try-on models saved in <code>public/models/</code>.
            </p>
          </div>
          <span className={`self-start sm:self-auto rounded-full px-4 py-1.5 text-xs font-semibold ${isLight ? 'bg-[#2563EB] text-white' : 'bg-white/10 text-white/70'}`}>
            {modelCount} Models across {categories.length} Categories
          </span>
        </div>

        {/* Model Upload & Category Creation Card */}
        <section className={cardClass}>
          <div className="flex items-center gap-2 mb-4">
            <UploadCloud size={18} className="text-[#e5373f]" />
            <h3 className="text-sm font-bold uppercase tracking-wider">Add New Studio Model</h3>
          </div>

          <form onSubmit={handleUploadModel} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">Category</label>
                  <button
                    type="button"
                    onClick={() => setIsNewCat(!isNewCat)}
                    className="text-[10px] font-semibold text-[#e5373f] hover:underline"
                  >
                    {isNewCat ? 'Choose existing category' : '+ Create new category'}
                  </button>
                </div>

                {isNewCat ? (
                  <input
                    type="text"
                    required
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    placeholder="e.g. Traditional, Winter Sportswear, Kids"
                    className={inputClass}
                  />
                ) : (
                  <select
                    value={uploadModelCat || 'Summer'}
                    onChange={(e) => setUploadModelCat(e.target.value)}
                    className={`w-full rounded-xl border px-3 py-2.5 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                      }`}
                  >
                    {availableCategories.map((catName) => {
                      const existing = categories.find((c) => c.category.toLowerCase() === catName.toLowerCase());
                      const count = existing ? existing.items.length : 0;
                      return (
                        <option key={catName} value={catName}>
                          {catName} {count > 0 ? `(${count} poses)` : '(Default Category)'}
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">Season (Collection)</label>
                  <button
                    type="button"
                    onClick={() => setShowNewSeasonModal(!showNewSeasonModal)}
                    className="text-[10px] font-semibold text-[#e5373f] hover:underline cursor-pointer"
                  >
                    {showNewSeasonModal ? 'Choose season' : '+ New Season'}
                  </button>
                </div>

                {showNewSeasonModal ? (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newSeasonInput}
                      onChange={(e) => setNewSeasonInput(e.target.value)}
                      placeholder="e.g. Monsoon, Spring"
                      className={inputClass}
                    />
                    <button
                      type="button"
                      onClick={(e) => void handleCreateSeason(e)}
                      className="px-3 rounded-xl bg-[#e5373f] text-white text-xs font-bold hover:bg-[#d42d35] cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                ) : (
                  <select
                    value={uploadModelSeason || 'All Seasons'}
                    onChange={(e) => setUploadModelSeason(e.target.value)}
                    className={`w-full rounded-xl border px-3 py-2.5 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                      }`}
                  >
                    <option value="All Seasons"> All Seasons (Universal)</option>
                    {seasons.map((s) => (
                      <option key={s} value={s}>
                        {s.toLowerCase() === 'summer' ? ' ' : s.toLowerCase() === 'winter' ? ' ' : ' '}{s}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">
                  {selectedBatchModels.length > 1 ? 'Batch Name Prefix' : 'Model Name'}
                </label>
                <input
                  type="text"
                  required={selectedBatchModels.length <= 1}
                  value={uploadModelName}
                  onChange={(e) => setUploadModelName(e.target.value)}
                  placeholder={selectedBatchModels.length > 1 ? 'e.g. Autumn Collection 2026' : 'e.g. Male Tracksuit Front Pose'}
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[10px] uppercase font-bold tracking-wider opacity-60">
                  Model Image File(s) — Select Single or Multi-Select
                </label>
                {selectedBatchModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBatchModels([]);
                      setUploadModelDataUrl('');
                      setUploadModelName('');
                    }}
                    className="text-[10px] font-semibold text-rose-400 hover:underline cursor-pointer"
                  >
                    Clear Selection
                  </button>
                )}
              </div>

              <input
                ref={modelFileInput}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/*"
                className="hidden"
                onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
                onChange={async (e) => {
                  const files = e.target.files ? Array.from(e.target.files) : [];
                  if (files.length === 0) return;
                  try {
                    const items: Array<{ name: string; dataUrl: string; size: number }> = [];
                    for (const f of files) {
                      const std = await prepareAndStandardizeImage(f, 'model');
                      items.push({
                        name: f.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '),
                        dataUrl: std.dataUrl,
                        size: f.size,
                      });
                    }
                    setSelectedBatchModels(items);
                    setUploadModelDataUrl(items[0]?.dataUrl || '');
                    if (items.length === 1) {
                      setUploadModelName(items[0]?.name || 'Model Pose');
                    } else {
                      setUploadModelName(`${items.length} Poses Batch`);
                    }
                  } catch (err: any) {
                    alert('Could not read image(s): '+ err.message);
                  }
                }}
              />

              <div className="mt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => modelFileInput.current?.click()}
                  className={`rounded-xl border px-4 py-2.5 text-xs font-semibold transition cursor-pointer flex items-center gap-2 ${isLight
                    ? 'border-gray-300 bg-gray-100 text-gray-800 hover:bg-[#2563EB] text-white'
                    : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
                    }`}
                >
                  <UploadCloud size={15} />
                  <span>
                    {selectedBatchModels.length > 0
                      ? `Change Selection (${selectedBatchModels.length} selected)…`
                      : 'Select Model Images (Any number at once)…'}
                  </span>
                </button>

                {selectedBatchModels.length === 1 && uploadModelDataUrl && (
                  <div className="flex items-center gap-3">
                    <img
                      src={uploadModelDataUrl}
                      alt="Preview"
                      className="h-12 w-9 rounded-lg object-cover border border-white/20"
                    />
                    <span className="text-xs text-emerald-400 font-medium flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> 1 model image ready
                    </span>
                  </div>
                )}

                {selectedBatchModels.length > 1 && (
                  <span className="text-xs text-emerald-400 font-medium flex items-center gap-1.5 bg-emerald-500/10 border border-emerald-500/30 px-3 py-1.5 rounded-xl">
                    <Check className="w-3.5 h-3.5" />
                    <strong>{selectedBatchModels.length} models</strong> ready for batch upload
                  </span>
                )}
              </div>

              {/* Multi-Model Preview Grid */}
              {selectedBatchModels.length > 1 && (
                <div className="mt-3.5 space-y-2">
                  <p className={`text-[11px] font-semibold ${isLight ? 'text-gray-700' : 'text-white/60'}`}>
                    Selected Models ({selectedBatchModels.length}):
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2.5 max-h-60 overflow-y-auto p-2 rounded-xl border border-white/10 bg-black/20">
                    {selectedBatchModels.map((item, idx) => (
                      <div
                        key={idx}
                        className={`relative rounded-lg border p-1.5 flex flex-col group ${isLight ? 'border-gray-200 bg-white' : 'border-white/10 bg-white/[0.03]'
                          }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const updated = selectedBatchModels.filter((_, i) => i !== idx);
                            setSelectedBatchModels(updated);
                            if (updated.length > 0) {
                              setUploadModelDataUrl(updated[0].dataUrl);
                              setUploadModelName(`${updated.length} Poses Batch`);
                            } else {
                              setUploadModelDataUrl('');
                              setUploadModelName('');
                            }
                          }}
                          className="absolute top-1 right-1 z-10 h-5 w-5 rounded-full bg-red-600/80 hover:bg-red-600 text-white flex items-center justify-center text-[10px] font-bold opacity-0 group-hover:opacity-100 transition cursor-pointer"
                          title="Remove model"
                        >
                          ✕
                        </button>
                        <img
                          src={item.dataUrl}
                          alt={item.name}
                          className="h-24 w-full object-cover rounded-md mb-1.5"
                        />
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSelectedBatchModels((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, name: val } : p))
                            );
                          }}
                          placeholder="Model pose title"
                          className={`w-full rounded px-1.5 py-0.5 text-[10px] font-medium border ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                            }`}
                          title="Edit pose name"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {modelMessage && (
              <p className={`rounded-xl p-3 text-xs ${modelMessage.startsWith('✓')
                ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-300'
                : 'bg-[#e5373f]/10 border border-[#e5373f]/30 text-[#ffb3b7]'
                }`}>
                {modelMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={uploadModelBusy || (!uploadModelDataUrl && selectedBatchModels.length === 0)}
              className="rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white px-6 py-2.5 text-xs font-bold uppercase tracking-wider transition disabled:opacity-50 shadow-md cursor-pointer flex items-center gap-2"
            >
              {uploadModelBusy ? (
                <>
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  <span>
                    {uploadModelProgress
                      ? `Uploading ${uploadModelProgress.total} Models to Library…`
                      : 'Uploading & Processing Model(s)…'}
                  </span>
                </>
              ) : (
                <span>
                  {selectedBatchModels.length > 1
                    ? `Save & Publish ${selectedBatchModels.length} Models to Library`
                    : 'Save & Publish Model to Library'}
                </span>
              )}
            </button>
          </form>
        </section>

        {/* Season Filter Bar for Admin */}
        <div className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${isLight ? 'bg-gray-50 border-gray-200' : 'bg-white/[0.02] border-white/10'
          }`}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-bold uppercase tracking-wider opacity-60">Season Filter:</span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setAdminSeasonFilter('all')}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition cursor-pointer ${adminSeasonFilter === 'all'
                  ? 'bg-[#e5373f] text-white shadow-sm'
                  : isLight
                    ? 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-100'
                    : 'bg-white/5 text-white/70 hover:bg-white/10'
                  }`}
              >
                 All Seasons
              </button>
              {seasons.map((s) => {
                const isActive = adminSeasonFilter.toLowerCase() === s.toLowerCase();
                const icon = s.toLowerCase() === 'summer' ? ' ' : s.toLowerCase() === 'winter' ? ' ' : ' ';
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setAdminSeasonFilter(s)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${isActive
                      ? 'bg-[#e5373f] text-white shadow-sm'
                      : isLight
                        ? 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-100'
                        : 'bg-white/5 text-white/70 hover:bg-white/10'
                      }`}
                  >
                    <span>{icon}{s}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const name = window.prompt('Enter new season name (e.g. Monsoon, Autumn, Spring):');
              if (name && name.trim()) {
                void (async () => {
                  try {
                    const res = await api.createSeason({ name: name.trim() });
                    if (res.seasons) setSeasons(res.seasons);
                    setModelMessage(`✓ New season "${name.trim()}"created successfully.`);
                    setTimeout(() => setModelMessage(''), 4000);
                  } catch (err: any) {
                    alert(err.message || 'Could not create season');
                  }
                })();
              }
            }}
            className="text-xs font-bold text-[#e5373f] hover:underline cursor-pointer flex items-center gap-1"
          >
            + Add New Season
          </button>
        </div>

        {/* Categories & Models Grid with Drag-and-Drop and Quick Move */}
        <div className="grid gap-6">
          {categories.map((cat, catIdx) => {
            const isOver = dragOverCat === cat.category;
            const filteredItems = cat.items.filter((item) => {
              if (adminSeasonFilter === 'all') return true;
              return !item.season || item.season.toLowerCase() === adminSeasonFilter.toLowerCase();
            });
            const moveCategoryOrder = async (direction: -1 | 1) => {
              const targetIdx = catIdx + direction;
              if (targetIdx < 0 || targetIdx >= categories.length) return;
              const next = [...categories];
              const [moved] = next.splice(catIdx, 1);
              next.splice(targetIdx, 0, moved);
              updateCategoriesAndCache(next);
              try {
                await api.reorderModelCategories(next.map((c) => c.category));
              } catch (err: any) {
                console.warn('[admin] Failed to reorder categories:', err?.message);
              }
            };
            return (
              <div
                key={cat.category}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverCat !== cat.category) setDragOverCat(cat.category);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  if (dragOverCat === cat.category) setDragOverCat(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCat(null);
                  const raw = e.dataTransfer.getData('text/plain');
                  if (!raw) return;
                  try {
                    const data = JSON.parse(raw);
                    if (data.modelId && data.currentCategory !== cat.category) {
                      void handleMoveModel(data.modelId, cat.category);
                    }
                  } catch { }
                }}
                className={`${cardClass} transition-all duration-200 ${isOver
                  ? isLight
                    ? 'border-[#e5373f] bg-rose-50/50 ring-2 ring-[#e5373f]/30'
                    : 'border-[#e5373f] bg-[#e5373f]/10 ring-2 ring-[#e5373f]/40'
                  : ''
                  }`}
              >
                <div className={`flex flex-wrap items-center justify-between gap-2 border-b pb-3 ${isLight ? 'border-gray-200' : 'border-white/5'}`}>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {renamingCategory === cat.category ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameCategory(cat.category, newCategoryRenameInput);
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          autoFocus
                          required
                          disabled={renamingBusy}
                          value={newCategoryRenameInput}
                          onChange={(e) => setNewCategoryRenameInput(e.target.value)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold focus:outline-none ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/20 bg-black text-white'
                            }`}
                          placeholder="New category name"
                        />
                        <button
                          type="submit"
                          disabled={renamingBusy || !newCategoryRenameInput.trim()}
                          className="rounded-lg bg-[#e5373f] text-white px-2.5 py-1 text-xs font-bold hover:bg-[#d42d35] transition disabled:opacity-50 cursor-pointer"
                        >
                          {renamingBusy ? 'Saving…' : 'Save'}
                        </button>
                        <button
                          type="button"
                          disabled={renamingBusy}
                          onClick={() => setRenamingCategory(null)}
                          className="rounded-lg border border-white/20 px-2 py-1 text-xs text-white/60 hover:text-white transition cursor-pointer"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={catIdx === 0}
                            onClick={() => void moveCategoryOrder(-1)}
                            className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-white/10 text-white/70 hover:bg-white/20 hover:text-white'}`}
                            title="Move category up"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            disabled={catIdx === categories.length - 1}
                            onClick={() => void moveCategoryOrder(1)}
                            className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-white/10 text-white/70 hover:bg-white/20 hover:text-white'}`}
                            title="Move category down"
                          >
                            ↓
                          </button>
                        </div>
                        <h3 className="text-xs font-bold uppercase tracking-wider opacity-80">{cat.category}</h3>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingCategory(cat.category);
                            setNewCategoryRenameInput(cat.category);
                          }}
                          className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${isLight ? 'bg-gray-100 text-gray-600 hover:bg-[#2563EB] text-white hover:text-gray-900' : 'bg-white/5 text-white/50 hover:bg-white/10 hover:text-white'
                            }`}
                          title={`Rename "${cat.category}"category`}
                        >
                          <Edit2 size={11} />
                          <span>Rename</span>
                        </button>
                      </>
                    )}
                    {isOver && (
                      <span className="text-[10px] font-bold text-[#e5373f] bg-[#e5373f]/15 border border-[#e5373f]/30 px-2 py-0.5 rounded-full">
                        Drop here to move into "{cat.category}"
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={categorySeasonMap[cat.category] ?? ''}
                      onChange={(e) => setCategorySeasonMap((prev) => ({ ...prev, [cat.category]: e.target.value }))}
                      className={`rounded-lg border px-2 py-1 text-[11px] font-semibold focus:outline-none ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/20 bg-black text-white'}`}
                      title={`Select season for all models in ${cat.category}`}
                    >
                      <option value="">Set Category Season…</option>
                      <option value="All Seasons"> All Seasons</option>
                      {seasons.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={savingCategorySeason === cat.category || !(categorySeasonMap[cat.category] ?? '')}
                      onClick={async () => {
                        const targetSeason = categorySeasonMap[cat.category] || '';
                        if (!targetSeason) return;
                        setSavingCategorySeason(cat.category);
                        try {
                          const clean = targetSeason === 'All Seasons' ? '' : targetSeason;
                          await api.updateModelCategorySeason({ category: cat.category, season: clean });
                          setCategories((prev) =>
                            prev.map((c) =>
                              c.category === cat.category
                                ? { ...c, items: c.items.map((it) => ({ ...it, season: clean })) }
                                : c
                            )
                          );
                          alert(`All models in "${cat.category}"updated to "${targetSeason}".`);
                        } catch (err: any) {
                          alert(err?.message || 'Failed to update category season.');
                        } finally {
                          setSavingCategorySeason(null);
                        }
                      }}
                      className="rounded-lg bg-[#e5373f] hover:bg-[#d42d35] text-white px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-40 cursor-pointer"
                    >
                      {savingCategorySeason === cat.category ? 'Applying…' : 'Apply to Category'}
                    </button>
                    <button
                      type="button"
                      disabled={deletingCategoryName === cat.category}
                      onClick={() => void handleDeleteModelCategory(cat.category)}
                      className="flex items-center gap-1 rounded-lg bg-red-600 hover:bg-red-500 text-white px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-40 cursor-pointer"
                      title={`Delete entire "${cat.category}" library`}
                    >
                      <Trash2 size={11} />
                      <span>{deletingCategoryName === cat.category ? 'Deleting…' : 'Delete Library'}</span>
                    </button>
                    <span className="text-[11px] opacity-50">
                      {filteredItems.length} {filteredItems.length !== cat.items.length ? `of ${cat.items.length} ` : ''}poses
                    </span>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6 min-h-[90px]">
                  {filteredItems.length === 0 ? (
                    <div className="col-span-full border border-dashed border-white/10 rounded-xl p-4 text-center text-xs opacity-40">
                      {cat.items.length === 0
                        ? 'No models in this category yet. Drag and drop any model here to add it.'
                        : `No models match season "${adminSeasonFilter}". Drag and drop or assign models to this season.`}
                    </div>
                  ) : (
                    filteredItems.map((item) => {
                      const isDraggingThis = draggedModel?.id === item.id;
                      const isMovingThis = movingModelId === item.id;
                      const isUpdatingSeason = updatingModelSeasonId === item.id;
                      return (
                        <div
                          key={item.id}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', JSON.stringify({ modelId: item.id, currentCategory: cat.category }));
                            setDraggedModel({ id: item.id, name: item.name, currentCategory: cat.category });
                          }}
                          onDragEnd={() => {
                            setDraggedModel(null);
                            setDragOverCat(null);
                          }}
                          className={`group relative overflow-hidden rounded-xl border transition-all cursor-grab active:cursor-grabbing ${isDraggingThis ? 'opacity-30 scale-95 border-dashed border-[#e5373f]' : ''
                            } ${isLight ? 'border-gray-200 bg-gray-100 hover:border-gray-400' : 'border-white/5 bg-black/40 hover:border-white/20'}`}
                          title="Drag to another category or use dropdowns to change Category or Season"
                        >
                          <img
                            src={resolveImageUrl(item.url)}
                            alt={item.name}
                            onError={(e) => {
                              const el = e.currentTarget;
                              const assetFallback = `/api/models/asset?id=${encodeURIComponent(item.id)}`;
                              const pathFallback = `/models/${item.id.split('/').map(encodeURIComponent).join('/')}`;
                              if (item.id && !el.dataset.triedPath) {
                                el.dataset.triedPath = '1';
                                el.src = pathFallback;
                              } else if (item.id && !el.dataset.triedAsset) {
                                el.dataset.triedAsset = '1';
                                el.src = assetFallback;
                              } else {
                                const parent = el.closest('div');
                                if (parent) (parent as HTMLElement).style.display = 'none';
                              }
                            }}
                            className="aspect-[3/4] w-full object-cover cursor-pointer"
                            onClick={(e) => setLightboxImg(e.currentTarget.currentSrc || e.currentTarget.src || resolveImageUrl(item.url))}
                          />

                          {/* Top Overlay: Category Move & Season Badge */}
                          <div className="absolute top-2 left-2 flex items-center gap-1 z-10 opacity-0 group-hover:opacity-100 transition-opacity">
                            <span
                              className="p-1 rounded-md bg-black/80 text-white/70 shadow text-[9px] flex items-center gap-0.5 border border-white/10"
                              title="Drag to another category"
                            >
                              <Move size={11} />
                            </span>

                            <select
                              value={cat.category}
                              disabled={isMovingThis}
                              onChange={(e) => {
                                const target = e.target.value;
                                if (target && target !== cat.category) {
                                  void handleMoveModel(item.id, target);
                                }
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="text-[9px] font-bold rounded-md bg-black/85 text-white/90 border border-white/20 px-1 py-0.5 cursor-pointer hover:bg-black hover:border-[#e5373f] transition-colors"
                              title="Quick move to another category"
                            >
                              <option value={cat.category} disabled>Move…</option>
                              {categories.map((c) => (
                                <option key={c.category} value={c.category} disabled={c.category === cat.category}>
                                  {c.category === cat.category ? `✓ ${c.category}` : `→ ${c.category}`}
                                </option>
                              ))}
                            </select>
                          </div>

                          {/* Delete Model Button */}
                          <button
                            type="button"
                            disabled={deletingModelId === item.id || isMovingThis}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteModel(item.id);
                            }}
                            title="Remove this model from library"
                            className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/75 text-white/70 hover:text-[#ff5252] hover:bg-black transition-all opacity-0 group-hover:opacity-100 shadow-md z-10"
                          >
                            <Trash2 size={13} />
                          </button>

                          {/* Moving / Updating Spinner */}
                          {(isMovingThis || isUpdatingSeason) && (
                            <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-1.5 z-20">
                              <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                              <span className="text-[9px] font-bold text-white">
                                {isMovingThis ? 'Moving…' : 'Saving Season…'}
                              </span>
                            </div>
                          )}

                          {/* Bottom Overlay: Model Name + Quick Season Switcher */}
                          <div className="absolute bottom-0 inset-x-0 bg-black/80 backdrop-blur-sm px-1.5 py-1 flex items-center justify-between gap-1">
                            <p className="truncate text-[9px] text-white/90 font-medium max-w-[55%]">
                              {item.name}
                            </p>
                            <select
                              value={item.season || 'All Seasons'}
                              disabled={isUpdatingSeason}
                              onChange={(e) => void handleUpdateModelSeason(item.id, e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                              className="text-[8px] font-bold rounded bg-white/10 hover:bg-white/20 text-white border border-white/20 px-1 py-0.5 cursor-pointer outline-none shrink-0"
                              title="Assign model to season"
                            >
                              <option value="All Seasons"className="bg-neutral-900 text-white"> All</option>
                              {seasons.map((s) => (
                                <option key={s} value={s} className="bg-neutral-900 text-white">
                                  {s.toLowerCase() === 'summer' ? ' ' : s.toLowerCase() === 'winter' ? ' ' : ''}{s}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  /* ---------------------------------------------------- TAB 7: PROBLEM LOGS */
  const renderProblems = () => {
    const filtered = systemLogs.filter((l) => {
      if (problemFilter === 'unresolved') return !l.resolved;
      if (problemFilter === 'resolved') return l.resolved;
      return true;
    });

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold tracking-tight flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              <span>System problem logs & diagnostics</span>
            </h2>
            <p className="text-xs opacity-60">
              Captures all technical failures, Fashn.ai API rejections, video errors, and database exceptions.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadSystemLogs}
              disabled={problemsLoading}
              className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50' : 'border-white/10 bg-white/5 hover:bg-white/10'
                }`}
            >
              <RefreshCw size={12} className={problemsLoading ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleClearAllProblems}
              disabled={systemLogs.length === 0}
              className="flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-[#ff5252] px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-40"
            >
              <Trash2 size={12} />
              Clear Logs
            </button>
          </div>
        </div>

        {/* Status Metrics */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className={cardClass}>
            <span className="text-[10px] uppercase font-bold tracking-wider opacity-50">Total Logged Problems</span>
            <p className="text-2xl font-bold mt-1">{systemLogs.length}</p>
          </div>
          <div className={cardClass}>
            <span className="text-[10px] uppercase font-bold tracking-wider text-[#ff5252]">Active / Unresolved</span>
            <p className="text-2xl font-bold mt-1 text-[#ff5252]">{unresolvedProblemsCount}</p>
          </div>
          <div className={cardClass}>
            <span className="text-[10px] uppercase font-bold tracking-wider text-emerald-400">Resolved</span>
            <p className="text-2xl font-bold mt-1 text-emerald-400">{systemLogs.length - unresolvedProblemsCount}</p>
          </div>
        </div>

        {/* Filter Pills */}
        <div className="flex gap-2">
          {(['all', 'unresolved', 'resolved'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setProblemFilter(mode)}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold capitalize transition ${problemFilter === mode
                ? 'bg-[#e5373f] text-white shadow-sm'
                : isLight
                  ? 'bg-[#2563EB] text-white/80 text-gray-700 hover:bg-gray-300'
                  : 'bg-white/5 text-white/60 hover:bg-white/10'
                }`}
            >
              {mode === 'all' ? `All (${systemLogs.length})` : mode === 'unresolved' ? `Unresolved (${unresolvedProblemsCount})` : 'Resolved'}
            </button>
          ))}
        </div>

        {/* Logs List */}
        {filtered.length === 0 ? (
          <div className={`${cardClass} text-center py-16`}>
            <CheckCircle2 size={36} className="text-emerald-400 mx-auto mb-3 opacity-80" />
            <h3 className="text-base font-bold">No {problemFilter === 'unresolved' ? 'active' : ''} problems detected</h3>
            <p className="text-xs opacity-50 mt-1">Studio operations, API requests, and renders are functioning cleanly.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((log) => {
              const isCopied = copiedProblemId === log.id;
              return (
                <div
                  key={log.id}
                  className={`rounded-2xl border p-5 transition-all ${log.resolved
                    ? isLight ? 'border-gray-200 bg-gray-50 opacity-60' : 'border-white/5 bg-white/[0.01] opacity-60'
                    : isLight ? 'border-red-200 bg-red-50/40 shadow-sm' : 'border-red-500/20 bg-red-950/10 shadow-sm'
                    }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`rounded-md px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${log.severity === 'error'
                        ? 'bg-[#e5373f] text-white'
                        : log.severity === 'warning'
                          ? 'bg-amber-500 text-black'
                          : 'bg-blue-500 text-white'
                        }`}>
                        {log.severity}
                      </span>
                      <span className={`rounded-md px-2 py-0.5 text-[9px] font-mono ${isLight ? 'bg-[#2563EB] text-white' : 'bg-white/10 text-white/70'
                        }`}>
                        [{log.module}]
                      </span>
                      <span className="text-[11px] opacity-50">
                        {new Date(log.timestamp).toLocaleString()}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyProblemForAi(log)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold shadow-sm transition ${isCopied
                          ? 'bg-emerald-500 text-white'
                          : 'bg-[#e5373f] hover:bg-[#d42d35] text-white'
                          }`}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                        {isCopied ? 'Copied for AI agent' : 'Copy problem for AI agent'}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleResolveProblem(log.id)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${log.resolved
                          ? 'border-gray-400 text-gray-500 hover:text-gray-900'
                          : 'border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10'
                          }`}
                      >
                        {log.resolved ? 'Mark Active' : 'Resolve'}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteProblem(log.id)}
                        className="p-1 text-white/30 hover:text-red-400 transition"
                        title="Delete log"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  <h4 className="text-sm font-bold text-[#ff5252]">{log.title}</h4>
                  <p className="mt-1 text-xs leading-relaxed opacity-85 font-mono">{log.message}</p>

                  <div className="mt-3 flex items-center gap-4 text-[11px] opacity-60">
                    <span>User: <strong>{log.userEmail}</strong></span>
                    {log.userId && <span>ID: <code className="text-[10px]">{log.userId}</code></span>}
                  </div>

                  {log.details && log.details !== 'null' && log.details !== '""' && (
                    <details className="mt-3 rounded-xl border border-white/10 bg-black/40 p-3 text-xs">
                      <summary className="cursor-pointer text-[10px] uppercase font-bold tracking-wider opacity-60 select-none">
                        View Technical Payload Details
                      </summary>
                      <pre className="mt-2 text-[10px] font-mono overflow-x-auto text-white/80 p-2 rounded bg-black/60 max-h-48">
                        {log.details}
                      </pre>
                    </details>
                  )}

                  {log.stack && (
                    <details className="mt-2 rounded-xl border border-red-500/20 bg-red-950/20 p-3 text-xs">
                      <summary className="cursor-pointer text-[10px] uppercase font-bold tracking-wider text-red-400 select-none">
                        View Stack Trace
                      </summary>
                      <pre className="mt-2 text-[10px] font-mono overflow-x-auto text-red-300 p-2 rounded bg-black/60 max-h-48">
                        {log.stack}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /* ---------------------------------------------------- TAB: ALL GENERATIONS & CREDITS LEDGER */
  const renderGenerations = () => {
    const fashnCount = generationsList.filter((g) => g.folder !== 'ready' && !g.isManualUpload).length;
    const uploadedCount = generationsList.filter((g) => g.folder !== 'ready' && Boolean(g.isManualUpload)).length;
    const readyCount = generationsList.filter((g) => g.folder === 'ready').length;

    const filtered = generationsList.filter((g) => {
      if (genFolderTab === 'ready' && g.folder !== 'ready') return false;
      if (genFolderTab === 'uploaded' && (g.folder === 'ready' || !g.isManualUpload)) return false;
      if (genFolderTab === 'fashn' && (g.folder === 'ready' || Boolean(g.isManualUpload))) return false;
      if (genStatusFilter !== 'all') {
        const matchesStatus =
          genStatusFilter === 'completed'
            ? g.status === 'completed' || (!g.status && (g.url || g.outputUrl))
            : g.status === genStatusFilter;
        if (!matchesStatus) return false;
      }
      if (genTypeFilter !== 'all') {
        if (genTypeFilter === 'edited' && !g.isEdited && g.type !== 'edit' && g.mode !== 'edit' && !(g.prompt && /\b(edit|edited|option b)\b/i.test(g.prompt))) return false;
        if (genTypeFilter === 'video' && g.type !== 'video') return false;
        if (genTypeFilter === 'model-swap' && g.mode !== 'swap' && g.type !== 'model-swap') return false;
        if (genTypeFilter === 'tryon' && (g.type === 'video' || g.mode === 'swap' || g.type === 'model-swap' || g.isEdited || g.type === 'edit' || g.mode === 'edit' || (g.prompt && /\b(edit|edited|option b)\b/i.test(g.prompt)))) return false;
      }
      if (genSearch.trim()) {
        const q = genSearch.toLowerCase();
        const matchesEmail = (g.userEmail || '').toLowerCase().includes(q);
        const matchesName = (g.userName || '').toLowerCase().includes(q);
        const matchesPrompt = (g.prompt || '').toLowerCase().includes(q);
        const matchesId = (g.id || '').toLowerCase().includes(q);
        const matchesErr = (g.error || '').toLowerCase().includes(q);
        if (!matchesEmail && !matchesName && !matchesPrompt && !matchesId && !matchesErr) return false;
      }
      return true;
    });

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className={`text-lg font-semibold tracking-tight flex items-center gap-2 ${isLight ? 'text-slate-900' : 'text-white'}`}>
              <Film className="h-5 w-5 text-[#e5373f]" />
              <span>Studio generations & credit audit</span>
            </h2>
            <p className={`text-xs ${isLight ? 'text-slate-700' : 'text-white/60'}`}>
              Audit trail of every AI try-on, model-swap, and video render with exact credit deductions, status, and cluster error details.
            </p>
          </div>

          <button
            type="button"
            onClick={loadGenerations}
            disabled={generationsLoading}
            className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/10 bg-white/5 hover:bg-white/10'
              }`}
          >
            <RefreshCw size={12} className={generationsLoading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        {/* Metrics Cards */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className={cardClass}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-white/40'}`}>Total Generations</p>
            <p className="mt-1 text-2xl font-extrabold">{generationsTotal}</p>
          </div>
          <div className={cardClass}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-amber-900' : 'text-amber-400'}`}>Total Credits Deducted</p>
            <p className={`mt-1 text-2xl font-extrabold ${isLight ? 'text-amber-950 font-black' : 'text-amber-400'}`}>{generationsCreditsTotal}</p>
          </div>
          <div className={cardClass}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-emerald-900' : 'text-emerald-400'}`}>Successful Renders</p>
            <p className={`mt-1 text-2xl font-extrabold ${isLight ? 'text-emerald-900' : 'text-emerald-400'}`}>{generationsSuccessCount}</p>
          </div>
          <div className={cardClass}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-rose-900' : 'text-rose-400'}`}>Failed with Error</p>
            <p className={`mt-1 text-2xl font-extrabold ${isLight ? 'text-rose-900' : 'text-rose-400'}`}>{generationsFailedCount}</p>
          </div>
          <div className={cardClass}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-cyan-900' : 'text-cyan-400'}`}>In Progress</p>
            <p className={`mt-1 text-2xl font-extrabold ${isLight ? 'text-cyan-900' : 'text-cyan-400'}`}>{generationsProcessingCount}</p>
          </div>
        </div>

        {/* 3 Clean Sub-tabs: FASHN Generated | Uploaded | Ready to Use */}
        <div className="flex flex-wrap items-center gap-2">
          {([
            { id: 'fashn', label: 'FASHN Generated', count: fashnCount },
            { id: 'uploaded', label: 'Uploaded', count: uploadedCount },
            { id: 'ready', label: 'Ready to Use', count: readyCount },
          ] as const).map((st) => {
            const active = genFolderTab === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setGenFolderTab(st.id)}
                className={`rounded-xl px-4 py-2 text-xs font-bold transition cursor-pointer flex items-center gap-2 ${active
                  ? 'bg-[#2563EB] text-white shadow-sm'
                  : isLight
                    ? 'bg-white border border-gray-200 text-slate-700 hover:border-[#2563EB] hover:text-[#2563EB]'
                    : 'bg-white/5 border border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
                  }`}
              >
                <span>{st.label}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${active ? 'bg-white/20 text-white' : isLight ? 'bg-gray-100 text-gray-700' : 'bg-white/10 text-white/70'}`}>
                  {st.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filters */}
        <div className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${isLight ? 'border-[#C9A468]/35 bg-[#0793d2]' : 'border-white/10 bg-white/[0.02]'
          }`}>
          <div className="flex flex-1 items-center gap-2 min-w-[240px]">
            <input
              type="text"
              value={genSearch}
              onChange={(e) => setGenSearch(e.target.value)}
              placeholder="Search by user email, prompt, ID, error..."
              className={`w-full rounded-xl border px-3 py-1.5 text-xs focus:outline-none ${isLight ? 'border-gray-300 bg-white text-gray-900 placeholder:text-gray-400 focus:border-[#e5373f]' : 'border-white/10 bg-black/50 text-white placeholder:text-white/30'
                }`}
            />
          </div>

          <div className="flex items-center gap-2">
            <select
              value={genStatusFilter}
              onChange={(e) => setGenStatusFilter(e.target.value as any)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                }`}
            >
              <option value="all">All Statuses</option>
              <option value="completed">Completed Only</option>
              <option value="failed">Failed Only (Errors)</option>
              <option value="processing">Processing</option>
              <option value="refunded">Refunded</option>
            </select>

            <select
              value={genTypeFilter}
              onChange={(e) => setGenTypeFilter(e.target.value as any)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-black/60 text-white'
                }`}
            >
              <option value="all">All Types</option>
              <option value="edited">Edited &amp; Option B</option>
              <option value="tryon">Virtual Try-On</option>
              <option value="model-swap">Model Swap</option>
              <option value="video">Runway Video</option>
            </select>
          </div>
        </div>

        {/* Generations Table */}
        <div className={`overflow-hidden rounded-2xl border shadow-sm ${isLight ? 'border-[#C9A468]/35 bg-[#0793d2]' : 'border-white/10 bg-white/[0.02]'
          }`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className={`border-b text-[10px] font-bold uppercase tracking-wider ${isLight ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-white/10 bg-white/5 text-white/50'
                }`}>
                <tr>
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Type &amp; Res</th>
                  <th className="py-3 px-4">Credits</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Output / Error Details</th>
                  <th className="py-3 px-4">Time</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isLight ? 'divide-[#C9A468]/25' : 'divide-white/5'}`}>
                {(() => {
                  const seenKeys = new Set<string>();
                  const uniqueFiltered = filtered.filter((g) => {
                    if (g.isEdited || g.type === 'edit' || (g as any).isNewSnapshot) return true;
                    const targetUrl = g.outputUrl || g.url || g.highResUrl || g.remoteUrl;
                    if (!targetUrl) return true;
                    const filename = targetUrl.split('?')[0].split('/').pop() || targetUrl;
                    if (seenKeys.has(targetUrl) || (filename && filename.length > 5 && seenKeys.has(filename))) return false;
                    seenKeys.add(targetUrl);
                    if (filename && filename.length > 5) seenKeys.add(filename);
                    return true;
                  });

                  return uniqueFiltered.length === 0 ? (
                    <tr>
                      <td colSpan={7} className={`py-12 text-center ${isLight ? 'text-slate-800' : 'text-white/40'}`}>
                        {generationsList.length === 0 ? 'No generations logged yet.' : 'No generations match the filter criteria.'}
                      </td>
                    </tr>
                  ) : (
                    uniqueFiltered.map((g) => {
                      const isSuccess = g.status === 'completed' || (!g.status && (g.url || g.outputUrl));
                      const isFailed = g.status === 'failed';
                      const isRefunded = g.status === 'refunded';
                      const isProcessing = g.status === 'processing';
                      const displayUrl = g.outputUrl || g.url;

                      return (
                        <tr key={g.id} className={`transition-colors ${isLight ? 'hover:bg-gray-50' : 'hover:bg-white/[0.02]'}`}>
                          <td className="py-3 px-4">
                            <p className="font-bold text-xs truncate max-w-[180px]">{g.userEmail || 'Anonymous'}</p>
                            {g.userName && <p className="text-[10px] opacity-70">{g.userName}</p>}
                            <p className="text-[9px] font-mono opacity-40 truncate max-w-[150px]">ID: {g.userId?.slice(0, 10)}…</p>
                          </td>

                          <td className="py-3 px-4">
                            <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${g.type === 'video'
                              ? 'bg-[#C9A468]/15 text-[#E7CFA4] border border-[#C9A468]/40'
                              : g.mode === 'swap' || g.type === 'model-swap'
                                ? 'bg-cyan-500/20 text-cyan-700 border border-cyan-500/30'
                                : 'bg-emerald-500/20 text-emerald-700 border border-emerald-500/30'
                              }`}>
                              {g.type === 'video' ? 'Video' : g.mode === 'swap' || g.type === 'model-swap' ? 'Swap' : 'Try-On'}
                            </span>
                            {Boolean(g.isEdited || g.type === 'edit' || (g.prompt && /\b(edit|edited|option b)\b/i.test(g.prompt))) && (
                              <span className="inline-block ml-1 rounded-md px-1.5 py-0.2 text-[9px] font-black uppercase tracking-wider bg-amber-400 text-black border border-amber-300 shadow-xs">
                                 EDITED
                              </span>
                            )}
                            <span className="block mt-1 font-mono text-[10px] font-bold opacity-80">
                              {g.resolution || (g.type === 'video' ? 'HD' : '1K')}
                            </span>
                          </td>

                          <td className="py-3 px-4">
                            <span className={`font-mono text-xs font-bold ${g.creditsUsed > 0
                              ? isLight ? 'text-amber-900 font-extrabold' : 'text-amber-400 font-extrabold'
                              : 'opacity-50'
                              }`}>
                              {g.creditsUsed > 0 ? `-${g.creditsUsed} credit${g.creditsUsed > 1 ? 's' : ''}` : '0 credits'}
                            </span>
                          </td>

                          <td className="py-3 px-4">
                            {isSuccess && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 text-emerald-800 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-bold">
                                Completed
                              </span>
                            )}
                            {isFailed && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 text-rose-800 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold">
                                Failed
                              </span>
                            )}
                            {isProcessing && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 text-amber-800 border border-amber-500/40 px-2 py-0.5 text-[10px] font-bold">
                                Processing
                              </span>
                            )}
                            {isRefunded && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/20 text-cyan-800 border border-cyan-500/40 px-2 py-0.5 text-[10px] font-bold">
                                Refunded
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 max-w-[280px]">
                            {displayUrl && (
                              <div className="flex items-center gap-2 mb-1">
                                {g.type === 'video' ? (
                                  <video
                                    src={resolveImageUrl(displayUrl)}
                                    className="h-10 w-8 rounded object-cover cursor-pointer border border-white/20"
                                    onClick={() => setPreviewGenItem(g)}
                                  />
                                ) : (
                                  <img
                                    src={resolveImageUrl(displayUrl)}
                                    alt="render"
                                    loading="lazy"
                                    className="h-10 w-8 rounded object-cover cursor-pointer border border-white/20 transition-opacity hover:opacity-90"
                                    onClick={() => setPreviewGenItem(g)}
                                  />
                                )}
                                <span className="text-[10px] opacity-70 underline cursor-pointer"onClick={() => setPreviewGenItem(g)}>
                                  Click to view render
                                </span>
                              </div>
                            )}

                            {g.error ? (
                              <div className="rounded-lg bg-rose-500/15 border border-rose-500/30 p-2 text-rose-900 text-[10px] font-medium leading-relaxed">
                                <strong>Error:</strong> {g.error}
                              </div>
                            ) : g.prompt ? (
                              <p className="text-[10px] opacity-75 truncate max-w-full"title={g.prompt}>
                                &ldquo;{g.prompt}&rdquo;
                              </p>
                            ) : (
                              <span className="text-[10px] opacity-40">Standard Generation</span>
                            )}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap text-[11px] opacity-70">
                            {g.createdAt ? new Date(g.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                          </td>

                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {g.creditsUsed > 0 && !isRefunded && (
                                <button
                                  type="button"
                                  onClick={() => void handleRefundGeneration(g)}
                                  disabled={refundingGenId === g.id}
                                  className="rounded-full bg-cyan-600 hover:bg-cyan-500 text-white px-2.5 py-1 text-[10px] font-bold uppercase transition disabled:opacity-50"
                                  title="Refund credits to this user"
                                >
                                  {refundingGenId === g.id ? '…' : `↺ Refund (${g.creditsUsed})`}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => void handleDeleteGeneration(g.id)}
                                className="rounded-full p-1.5 text-rose-600 hover:bg-rose-500/20 transition"
                                title="Delete generation entry"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  );
                })()}
              </tbody>
            </table>
          </div>
        </div>

        {/* Preview Lightbox Modal */}
        {previewGenItem && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
            onClick={() => setPreviewGenItem(null)}
          >
            <div
              className={`relative max-w-2xl w-full rounded-2xl border p-6 ${isLight ? 'bg-[#756357] border-[#C9A468]/35 text-slate-900' : 'bg-black/95 border-white/20 text-white'
                }`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-bold text-sm">Generation Preview</h3>
                  <p className="text-xs opacity-70">{previewGenItem.userEmail} &middot; {previewGenItem.type} ({previewGenItem.resolution || '1K'})</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewGenItem(null)}
                  className="rounded-full p-1.5 bg-black/40 text-white hover:bg-black/70"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="max-h-[60vh] flex items-center justify-center overflow-hidden rounded-2xl bg-black/40">
                {previewGenItem.type === 'video' ? (
                  <video src={resolveImageUrl(previewGenItem.outputUrl || previewGenItem.url || '')} controls autoPlay loop className="max-h-[58vh] rounded-xl object-contain" />
                ) : (
                  <img src={resolveImageUrl(previewGenItem.outputUrl || previewGenItem.url || '')} alt="generation"className="max-h-[58vh] rounded-xl object-contain" />
                )}
              </div>

              {previewGenItem.prompt && (
                <p className="mt-3 text-xs opacity-80">&ldquo;{previewGenItem.prompt}&rdquo;</p>
              )}

              <div className="mt-4 flex items-center justify-between pt-3 border-t border-white/10 text-xs">
                <span>Credits Used: <strong className={isLight ? 'text-amber-950 font-black' : 'text-amber-500'}>{previewGenItem.creditsUsed}</strong></span>
                <button
                  type="button"
                  onClick={() => {
                    const dlUrl = previewGenItem.outputUrl || previewGenItem.url;
                    if (dlUrl) {
                      void downloadDirectFile(resolveImageUrl(dlUrl), `pixeljadu-admin-output-${previewGenItem.id || Date.now()}.png`);
                    }
                  }}
                  className="rounded-full bg-[#e5373f] hover:bg-[#d42d35] text-white px-4 py-1.5 text-xs font-bold uppercase tracking-wider transition cursor-pointer"
                >
                  Download Output
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderPlanPricingCard = () => {
    const plansMeta = [
      { id: 'starter', name: 'Starter Trial', badge: 'Free Trial', badgeColor: 'bg-slate-500/20 text-slate-300' },
      { id: 'ondemand', name: 'On-Demand Growth', badge: 'Growth Drops', badgeColor: 'bg-blue-500/20 text-blue-400' },
      { id: 'pro', name: 'Pro Atelier', badge: 'Most Popular', badgeColor: 'bg-[#e5373f]/20 text-[#e5373f]' },
      { id: 'ultra', name: 'Ultra Haute-Couture', badge: 'Enterprise Atelier', badgeColor: 'bg-amber-500/20 text-amber-400' },
    ];

    return (
      <div className={cardClass}>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-white/10">
          <div>
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-[#e5373f]" />
              <h3 className="text-sm font-bold uppercase tracking-wider">Subscription Plans & Pricing Editor</h3>
            </div>
            <p className="text-xs opacity-60 mt-0.5">
              Edit the prices (USD & optional fixed INR) and monthly credit allocations for customer plans. Changes apply immediately across the entire studio and payment gateway.
            </p>
          </div>
          <button
            type="button"
            disabled={savingPlans}
            onClick={() => void handleSavePlanPrices()}
            className="flex items-center justify-center gap-2 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] px-4 py-2 text-xs font-bold uppercase tracking-wider text-white shadow-md transition disabled:opacity-50 cursor-pointer shrink-0"
          >
            {savingPlans ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Saving Prices...</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Save Plan Prices</span>
              </>
            )}
          </button>
        </div>

        {planSaveStatus && (
          <div className={`mt-4 p-3 rounded-xl border text-xs flex items-center gap-2 ${planSaveStatus.ok
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
            : 'bg-red-500/10 border-red-500/30 text-red-400'
            }`}>
            {planSaveStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            <span>{planSaveStatus.message}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5">
          {plansMeta.map((pm) => {
            const p = planPrices[pm.id] || { priceUSD: 0, credits: 0 };
            const effectiveInr = p.priceINR && Number(p.priceINR) > 0 ? Number(p.priceINR) : Math.round((p.priceUSD || 0) * 94);
            return (
              <div
                key={pm.id}
                className={`p-4 rounded-2xl border transition ${isLight
                  ? 'bg-gray-50 border-gray-200'
                  : 'bg-white/[0.02] border-white/10 hover:border-white/20'
                  }`}
              >
                <div className="flex items-center justify-between gap-1 mb-2">
                  <h4 className="text-xs font-extrabold truncate">{pm.name}</h4>
                  <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider shrink-0 ${pm.badgeColor}`}>
                    {pm.badge}
                  </span>
                </div>

                {/* Price in USD */}
                <div className="mt-3">
                  <label className="text-[10px] font-semibold opacity-70 block uppercase tracking-wider">
                    Price in USD ($)
                  </label>
                  <div className="relative mt-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold opacity-40">$</span>
                    <input
                      type="number"
                      min="0"
                      value={p.priceUSD}
                      onChange={(e) => {
                        isEditingPlansRef.current = true;
                        const val = Math.max(0, Number(e.target.value));
                        setPlanPrices((prev) => ({
                          ...prev,
                          [pm.id]: { ...prev[pm.id], priceUSD: val },
                        }));
                      }}
                      className={`${inputClass} pl-7 mt-0`}
                    />
                  </div>
                </div>

                {/* Fixed Price in INR (Optional) */}
                <div className="mt-3">
                  <label className="text-[10px] font-semibold opacity-70 block uppercase tracking-wider">
                    Fixed INR (₹, optional)
                  </label>
                  <div className="relative mt-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold opacity-40">₹</span>
                    <input
                      type="number"
                      min="0"
                      placeholder="Auto (USD conversion)"
                      value={p.priceINR ? p.priceINR : ''}
                      onChange={(e) => {
                        isEditingPlansRef.current = true;
                        const val = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value));
                        setPlanPrices((prev) => ({
                          ...prev,
                          [pm.id]: { ...prev[pm.id], priceINR: val },
                        }));
                      }}
                      className={`${inputClass} pl-7 mt-0`}
                    />
                  </div>
                  <span className="text-[9px] opacity-50 mt-1 block">
                    {p.priceINR && Number(p.priceINR) > 0 ? 'Fixed manual INR override' : 'Auto-converts from USD'}
                  </span>
                </div>

                {/* Monthly Credits */}
                <div className="mt-3">
                  <label className="text-[10px] font-semibold opacity-70 block uppercase tracking-wider">
                    Monthly Credits
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={p.credits}
                    onChange={(e) => {
                      isEditingPlansRef.current = true;
                      const val = Math.max(0, Number(e.target.value));
                      setPlanPrices((prev) => ({
                        ...prev,
                        [pm.id]: { ...prev[pm.id], credits: val },
                      }));
                    }}
                    className={`${inputClass} mt-1`}
                  />
                </div>

                {/* Photoshoots Quota (1 photoshoot = 5 poses) */}
                <div className="mt-3">
                  <label className="text-[10px] font-semibold opacity-70 block uppercase tracking-wider">
                    Photoshoots (1 = 5 poses)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={p.photoshoots !== undefined ? p.photoshoots : (p.maxModels ?? (pm.id === 'ultra' ? 100 : pm.id === 'pro' ? 60 : pm.id === 'ondemand' ? 20 : 3))}
                    onChange={(e) => {
                      isEditingPlansRef.current = true;
                      const val = Math.max(0, Number(e.target.value));
                      setPlanPrices((prev) => ({
                        ...prev,
                        [pm.id]: { ...prev[pm.id], photoshoots: val, maxModels: val },
                      }));
                    }}
                    className={`${inputClass} mt-1`}
                  />
                  <span className="text-[9px] text-[#e5373f] opacity-80 mt-1 block font-semibold">
                    1 photoshoot = 5 poses (Total {(p.photoshoots !== undefined ? p.photoshoots : (p.maxModels ?? (pm.id === 'ultra' ? 100 : pm.id === 'pro' ? 60 : pm.id === 'ondemand' ? 20 : 3))) * 5} poses)
                  </span>
                </div>

                {/* Live effective price calculation */}
                <div className={`mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between text-[11px] ${isLight ? 'text-slate-800' : 'text-slate-300'
                  }`}>
                  <span className="opacity-60">Customer Pays:</span>
                  <span className="font-extrabold text-amber-500">
                    {pm.id === 'starter' && p.priceUSD === 0 ? 'Free' : `₹${effectiveInr.toLocaleString('en-IN')}`}
                  </span>
                </div>

                {/* Gateway Status: Active / Deactivated */}
                <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between">
                  <span className="text-[10px] font-semibold opacity-70 uppercase tracking-wider">Gateway Status</span>
                  <button
                    type="button"
                    onClick={() => {
                      isEditingPlansRef.current = true;
                      const currentActive = p.active !== false;
                      setPlanPrices((prev) => ({
                        ...prev,
                        [pm.id]: { ...prev[pm.id], active: !currentActive },
                      }));
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase transition flex items-center gap-1.5 cursor-pointer ${p.active !== false
                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 hover:bg-emerald-500/30'
                      : 'bg-red-500/20 text-red-400 border border-red-500/40 hover:bg-red-500/30'
                      }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${p.active !== false ? 'bg-emerald-400' : 'bg-red-400'}`} />
                    {p.active !== false ? 'Active' : 'Deactivated'}
                  </button>
                </div>

                {/* Display State: Delete / Restore Plan */}
                <div className="mt-2 pt-2 border-t border-white/10 flex items-center justify-between">
                  <span className="text-[10px] font-semibold opacity-70 uppercase tracking-wider">Display State</span>
                  <button
                    type="button"
                    onClick={() => {
                      isEditingPlansRef.current = true;
                      const isDeleted = Boolean(p.deleted);
                      setPlanPrices((prev) => ({
                        ...prev,
                        [pm.id]: { ...prev[pm.id], deleted: !isDeleted },
                      }));
                    }}
                    className={`text-[10px] font-bold px-2.5 py-1 rounded-lg transition cursor-pointer ${p.deleted
                      ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/40'
                      : 'bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/20'
                      }`}
                  >
                    {p.deleted ? 'Restore Plan' : 'Delete / Hide Plan'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderGateway = () => {
    const filteredOrders = gatewayOrders.filter((ord) => {
      if (gatewayFilter === 'review') return ord.status === 'review';
      if (gatewayFilter === 'paid') return ord.status === 'paid';
      if (gatewayFilter === 'pending') return ord.status === 'pending';
      if (gatewayFilter === 'rejected') return ord.status === 'expired' || ord.status === 'failed';
      return true;
    });

    return (
      <div className="space-y-8 animate-in fade-in-50 duration-200">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-amber-500/10 text-amber-500">
                <CreditCard className="w-5 h-5" />
              </span>
              <h2 className="text-xl font-bold tracking-tight">UPI Gateway & Bank Settlements</h2>
            </div>
            <p className="text-xs opacity-60 mt-1 max-w-xl">
              Real-time payment tracking for UPI QR codes and Direct Bank Transfers. Auto-verifies with Paytm for Business and enables 1-click quota provisioning.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadGatewayData()}
              disabled={gatewayLoading}
              className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${isLight ? 'border-gray-200 bg-white hover:bg-gray-50 text-slate-800' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${gatewayLoading ? 'animate-spin' : ''}`} />
              <span>Refresh Orders</span>
            </button>
          </div>
        </div>

        {/* Top KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className={cardClass}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">Verified Revenue</span>
            <div className="mt-1 text-2xl font-black text-emerald-500">
              ₹{(gatewayStats.totalRevenue || 0).toLocaleString('en-IN')}
            </div>
            <p className="mt-1 text-[11px] opacity-60">Total received via UPI & Bank</p>
          </div>

          <div className={cardClass}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">Total Orders</span>
            <div className="mt-1 text-2xl font-black">
              {gatewayStats.totalOrders || gatewayOrders.length}
            </div>
            <p className="mt-1 text-[11px] opacity-60">Total gateway transactions</p>
          </div>

          <div className={cardClass}>
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-500">Needs Review</span>
              {gatewayStats.reviewCount > 0 && (
                <span className="w-2 h-2 rounded-full bg-amber-500" />
              )}
            </div>
            <div className="mt-1 text-2xl font-black text-amber-500">
              {gatewayStats.reviewCount || 0}
            </div>
            <p className="mt-1 text-[11px] opacity-60">Customer submitted UTR</p>
          </div>

          <div className={cardClass}>
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">Paid & Active</span>
            <div className="mt-1 text-2xl font-black text-emerald-400">
              {gatewayStats.paidCount || 0}
            </div>
            <p className="mt-1 text-[11px] opacity-60">Plans provisioned</p>
          </div>
        </div>

        {/* Orders Table Card */}
        <div className={cardClass}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-white/10">
            <div className="flex items-center gap-2">
              <QrCode className="w-4 h-4 text-[#e5373f]" />
              <h3 className="text-sm font-bold uppercase tracking-wider">Gateway Transactions</h3>
            </div>

            {/* Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {[
                { id: 'all', label: `All (${gatewayOrders.length})` },
                { id: 'review', label: `Needs Review (${gatewayStats.reviewCount || 0})` },
                { id: 'paid', label: `Paid (${gatewayStats.paidCount || 0})` },
                { id: 'pending', label: `Pending (${gatewayStats.pendingCount || 0})` },
                { id: 'rejected', label: 'Rejected' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setGatewayFilter(f.id as typeof gatewayFilter)}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition cursor-pointer ${gatewayFilter === f.id
                    ? 'bg-[#e5373f] text-white shadow-sm'
                    : isLight
                      ? 'bg-gray-100 hover:bg-[#2563EB] text-white'
                      : 'bg-white/5 hover:bg-white/10 text-white/70'
                    }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="py-16 text-center text-xs opacity-60">
              No gateway orders found for the selected filter.
            </div>
          ) : (
            <div className="overflow-x-auto mt-4">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 opacity-60 text-[10px] font-bold uppercase tracking-wider">
                    <th className="py-2.5 px-3">Order Ref</th>
                    <th className="py-2.5 px-3">Customer</th>
                    <th className="py-2.5 px-3">Plan</th>
                    <th className="py-2.5 px-3">Amount</th>
                    <th className="py-2.5 px-3">Method</th>
                    <th className="py-2.5 px-3">Customer UTR</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredOrders.map((ord) => {
                    const isBusy = orderActionBusy === ord.order_no;
                    return (
                      <tr key={ord.id} className="hover:bg-white/[0.02] transition">
                        <td className="py-3 px-3 font-mono font-bold text-amber-500 whitespace-nowrap">
                          {ord.order_no}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold">{ord.customer_name || 'Customer'}</div>
                          <div className="text-[11px] opacity-60 truncate max-w-[160px]">{ord.customer_email || 'No email'}</div>
                        </td>
                        <td className="py-3 px-3">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/10">
                            {ord.plan_name || ord.plan_id}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-bold whitespace-nowrap">
                          ₹{Number(ord.amount).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 opacity-80">
                            {ord.payment_method === 'bank' ? (
                              <>
                                <Building2 className="w-3.5 h-3.5 text-blue-400" />
                                <span>SBI Bank</span>
                              </>
                            ) : (
                              <>
                                <QrCode className="w-3.5 h-3.5 text-amber-400" />
                                <span>UPI QR</span>
                              </>
                            )}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px]">
                          {ord.utr || ord.customer_utr ? (
                            <span className="font-bold text-emerald-400 select-all">
                              {ord.utr || ord.customer_utr}
                            </span>
                          ) : (
                            <span className="opacity-40 italic">Not submitted</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${ord.status === 'paid'
                            ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                            : ord.status === 'review'
                              ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                              : ord.status === 'pending'
                                ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                                : 'bg-red-500/20 text-red-400 border border-red-500/30'
                            }`}>
                            {ord.status === 'paid' && <CheckCircle2 className="w-3 h-3" />}
                            <span>{ord.status}</span>
                          </span>
                        </td>
                        <td className="py-3 px-3 text-[11px] opacity-60 whitespace-nowrap">
                          {new Date(ord.created_at).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            {ord.status === 'paid' ? (
                              <>
                                <span className="text-[10px] text-emerald-400 font-bold uppercase bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                                  <Check className="w-3 h-3" />
                                  <span>Active</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleStartEditGatewayOrder(ord)}
                                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-[11px] transition shadow-sm cursor-pointer"
                                  title="Edit transaction details, UTR, or plan"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRejectGatewayOrder(ord.order_no)}
                                  className="px-2 py-1 rounded-lg bg-red-600/15 hover:bg-red-600/30 text-red-400 border border-red-500/30 font-semibold text-[11px] transition cursor-pointer"
                                  title="Revoke active plan activation"
                                >
                                  Revoke
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleApproveGatewayOrder(ord.order_no)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] transition shadow-sm disabled:opacity-50 cursor-pointer"
                                >
                                  {isBusy ? 'Saving...' : 'Approve & Activate'}
                                </button>
                                {ord.status !== 'expired' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRejectGatewayOrder(ord.order_no)}
                                    className="px-2 py-1 rounded-lg bg-red-600/20 hover:bg-red-600/40 text-red-400 border border-red-500/30 font-semibold text-[11px] transition disabled:opacity-50 cursor-pointer"
                                  >
                                    Reject
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleStartEditGatewayOrder(ord)}
                                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-[11px] transition shadow-sm cursor-pointer"
                                  title="Edit transaction details"
                                >
                                  Edit
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Plan Pricing Editor */}
        {renderPlanPricingCard()}

        {/* Payment Accounts & Configuration Form */}
        <div className={cardClass}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-white/10">
            <div className="flex items-center gap-2">
              <Settings className="w-4 h-4 text-[#e5373f]" />
              <h3 className="text-sm font-bold uppercase tracking-wider">Payment Account Settings</h3>
            </div>
            {gatewayAccounts.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] opacity-80">
                <span className="font-semibold">Connected Routes:</span>
                {gatewayAccounts.map((ac: any) => (
                  <span key={ac.id} className="px-2 py-0.5 rounded-full bg-white/10 font-medium">
                    {ac.label || ac.id}
                  </span>
                ))}
              </div>
            )}
          </div>

          {gwSettingsStatus && (
            <div className={`mt-4 p-3 rounded-xl border text-xs flex items-center gap-2 ${gwSettingsStatus.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : 'bg-red-500/10 border-red-500/30 text-red-400'
              }`}>
              {gwSettingsStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
              <span>{gwSettingsStatus.message}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-5">
            {/* Column 1: UPI & Paytm Auto-Verification */}
            <div className="space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-500 flex items-center gap-1.5">
                <QrCode className="w-3.5 h-3.5" />
                <span>Primary UPI & Paytm for Business</span>
              </h4>

              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Payee UPI ID</label>
                <input
                  type="text"
                  value={gwUpiId}
                  onChange={(e) => setGwUpiId(e.target.value)}
                  placeholder="e.g. yourupi@bank"
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Payee Display Name</label>
                <input
                  type="text"
                  value={gwPayeeName}
                  onChange={(e) => setGwPayeeName(e.target.value)}
                  placeholder="e.g. PAWAN KUMAR"
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Paytm Merchant ID (MID) &middot; Auto-Verification</label>
                <input
                  type="text"
                  value={gwPaytmMid}
                  onChange={(e) => setGwPaytmMid(e.target.value)}
                  placeholder="Enter Paytm for Business MID for instant automated checks"
                  className={inputClass}
                />
                <p className="text-[10px] opacity-50 mt-1">
                  Enables zero-touch verification using Paytm's Merchant Status API against the order number.
                </p>
              </div>
            </div>

            {/* Column 2: Direct Bank Transfer Details (SBI) */}
            <div className="space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-blue-400 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5" />
                <span>State Bank of India (Direct Bank Transfer)</span>
              </h4>

              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Beneficiary Name</label>
                <input
                  type="text"
                  value={gwBankAccountHolder}
                  onChange={(e) => setGwBankAccountHolder(e.target.value)}
                  placeholder="e.g. PAWAN KUMAR"
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Bank Name</label>
                <input
                  type="text"
                  value={gwBankName}
                  onChange={(e) => setGwBankName(e.target.value)}
                  placeholder="e.g. State Bank of India"
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-semibold opacity-70 block">Account Number</label>
                  <input
                    type="text"
                    value={gwBankAccountNumber}
                    onChange={(e) => setGwBankAccountNumber(e.target.value)}
                    placeholder="41614259248"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold opacity-70 block">IFSC Code</label>
                  <input
                    type="text"
                    value={gwBankIfsc}
                    onChange={(e) => setGwBankIfsc(e.target.value)}
                    placeholder="SBIN0011558"
                    className={inputClass}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* External UPI Gateway Integration (mynkdev-21/upi-gateway) */}
          <div className="mt-6 pt-5 border-t border-white/10 space-y-4">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#E7CFA4] flex items-center gap-1.5">
              <ExternalLink className="w-3.5 h-3.5" />
              <span>External UPI Gateway Bridge (mynkdev-21/upi-gateway)</span>
            </h4>
            <p className="text-[11px] opacity-60">
              Optional: connect an external self-hosted Laravel instance of `mynkdev-21/upi-gateway`if hosted on a separate PHP/MySQL server.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Gateway Base URL</label>
                <input
                  type="text"
                  value={gwUpiGatewayUrl}
                  onChange={(e) => setGwUpiGatewayUrl(e.target.value)}
                  placeholder="e.g. https://gateway.yourdomain.com"
                  className={inputClass}
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold opacity-70 block">Gateway Secret / Bearer API Key</label>
                <input
                  type="password"
                  value={gwUpiGatewayApiKey}
                  onChange={(e) => setGwUpiGatewayApiKey(e.target.value)}
                  placeholder="Enter API token for external webhook/order creation"
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10 flex justify-end">
            <button
              type="button"
              disabled={savingGwSettings}
              onClick={() => void handleSaveGatewaySettings()}
              className="px-5 py-2.5 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white font-bold text-xs uppercase tracking-wider transition shadow-md disabled:opacity-50 cursor-pointer"
            >
              {savingGwSettings ? 'Saving Settings...' : 'Save Payment Settings'}
            </button>
          </div>
        </div>

        {/* Gateway Order Edit Modal */}
        {editingGatewayOrder && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
            <div className={`w-full max-w-lg rounded-2xl border p-6 shadow-2xl ${isLight ? 'bg-white border-gray-300 text-gray-900' : 'bg-[#111116] border-white/20 text-white'}`}>
              <div className={`flex items-center justify-between border-b pb-4 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                <div>
                  <h3 className="text-base font-bold">Edit Gateway Transaction</h3>
                  <p className="text-xs font-mono text-amber-500 mt-0.5">#{editingGatewayOrder.order_no}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingGatewayOrder(null)}
                  className="rounded-lg p-1.5 opacity-60 hover:opacity-100 hover:bg-white/10 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {gwOrderError && (
                <div className="mt-4 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{gwOrderError}</span>
                </div>
              )}

              <div className="space-y-4 mt-4 text-xs">
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">Customer</label>
                  <div className={`p-2.5 rounded-xl border text-xs font-medium ${isLight ? 'bg-gray-50 border-gray-200' : 'bg-white/5 border-white/10'}`}>
                    <div>{editingGatewayOrder.customer_name || 'Customer'}</div>
                    <div className="opacity-60 text-[11px] font-mono mt-0.5">{editingGatewayOrder.customer_email || 'No email provided'}</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">Transaction Status</label>
                    <select
                      value={editGwStatus}
                      onChange={(e) => setEditGwStatus(e.target.value)}
                      className={inputClass}
                    >
                      <option value="paid">Paid & Approved (Active Plan)</option>
                      <option value="review">Needs Review (UTR Submitted)</option>
                      <option value="pending">Pending Payment</option>
                      <option value="expired">Expired / Rejected</option>
                      <option value="failed">Failed</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">Assigned Plan</label>
                    <select
                      value={editGwPlanId}
                      onChange={(e) => setEditGwPlanId(e.target.value)}
                      className={inputClass}
                    >
                      <option value="starter">Starter Trial (Free)</option>
                      <option value="ondemand">On-Demand Growth</option>
                      <option value="pro">Pro Atelier</option>
                      <option value="ultra">Ultra Haute-Couture</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">Amount (₹ INR)</label>
                    <input
                      type="number"
                      min="0"
                      value={editGwAmount}
                      onChange={(e) => setEditGwAmount(Number(e.target.value))}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">UTR / Bank Reference</label>
                    <input
                      type="text"
                      value={editGwUtr}
                      onChange={(e) => setEditGwUtr(e.target.value)}
                      placeholder="12-digit UTR reference"
                      className={inputClass}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block mb-1">Admin Audit Note</label>
                  <input
                    type="text"
                    value={editGwNote}
                    onChange={(e) => setEditGwNote(e.target.value)}
                    placeholder="e.g. Verified manually on SBI NetBanking"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={savingGwOrder}
                  onClick={() => void handleDeleteGatewayOrder(editingGatewayOrder.order_no)}
                  className="px-3.5 py-2 rounded-xl bg-red-600/15 hover:bg-red-600/30 text-red-400 border border-red-500/30 text-xs font-bold uppercase tracking-wider transition disabled:opacity-50 cursor-pointer"
                >
                  Delete Transaction
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingGatewayOrder(null)}
                    className="px-4 py-2 rounded-xl border border-white/20 hover:bg-white/10 text-xs font-semibold transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingGwOrder}
                    onClick={() => void handleSaveGatewayOrderEdit()}
                    className="px-5 py-2 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold uppercase tracking-wider transition shadow-md disabled:opacity-50 cursor-pointer"
                  >
                    {savingGwOrder ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderUserSets = () => {
    const userEmails = Array.from(new Set([
      ...adminUploadSetsList.map((s) => s.userEmail).filter(Boolean),
      ...generationsList.map((g) => g.userEmail).filter(Boolean)
    ]));

    const filteredSets = adminUploadSetsList.filter((s) => {
      const matchUser = userSetsFilterUser === 'all' || s.userEmail === userSetsFilterUser;
      const q = userSetsSearch.trim().toLowerCase();
      const matchSearch = !q || (s.clothName?.toLowerCase().includes(q) || s.modelName?.toLowerCase().includes(q) || s.userEmail?.toLowerCase().includes(q) || s.prompt?.toLowerCase().includes(q));
      return matchUser && matchSearch;
    });

    const filteredGens = generationsList.filter((g) => {
      const hasUrl = Boolean(g.url || g.outputUrl || g.remoteUrl || g.highResUrl);
      const matchUser = userSetsFilterUser === 'all' || g.userEmail === userSetsFilterUser;
      const q = userSetsSearch.trim().toLowerCase();
      const matchSearch = !q || (g.prompt?.toLowerCase().includes(q) || g.userEmail?.toLowerCase().includes(q) || g.userName?.toLowerCase().includes(q) || g.id?.toLowerCase().includes(q));
      return hasUrl && matchUser && matchSearch;
    });

    return (
      <div className="space-y-6">
        {/* Header & Controls Bar */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-black tracking-tight flex items-center gap-2">
              <Package className="w-5 h-5 text-[#e5373f]" />
              <span>User Sets &amp; Generated Assets</span>
            </h2>
            <p className="text-xs opacity-60 mt-0.5">
              Browse all user-uploaded clothing/model sets and generated studio renders. Use any asset directly in a delivery to any client or bundle into ZIP.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                void loadAdminUploadSets();
                void loadGenerations();
              }}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${isLight ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${adminUploadSetsLoading || generationsLoading ? 'animate-spin' : ''}`} />
              <span>Refresh Assets</span>
            </button>
          </div>
        </div>

        {/* View Switcher Tabs & Filters */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pb-2 border-b border-white/10">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setUserSetsSubTab('sets')}
              className={`key-press px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${userSetsSubTab === 'sets'
                ? 'bg-[#e5373f] text-white shadow-sm'
                : isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>User Sets ({adminUploadSetsList.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setUserSetsSubTab('renders')}
              className={`key-press px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${userSetsSubTab === 'renders'
                ? 'bg-[#e5373f] text-white shadow-sm'
                : isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                }`}
            >
              <Film className="w-3.5 h-3.5" />
              <span>Generated Renders ({generationsList.filter((g) => g.url || g.outputUrl).length})</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* User Filter Dropdown */}
            <select
              value={userSetsFilterUser}
              onChange={(e) => setUserSetsFilterUser(e.target.value)}
              className="rounded-xl border border-white/10 bg-black/40 px-3 py-1.5 text-xs text-white focus:outline-none"
            >
              <option value="all">All Users ({userEmails.length})</option>
              {userEmails.map((email) => (
                <option key={email} value={email}>{email}</option>
              ))}
            </select>

            {/* Search Input */}
            <input
              type="text"
              placeholder="Search assets..."
              value={userSetsSearch}
              onChange={(e) => setUserSetsSearch(e.target.value)}
              className="rounded-xl border border-white/10 bg-black/40 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none w-40 sm:w-56"
            />
          </div>
        </div>

        {/* Batch Actions Bar for User Sets / Renders */}
        {selectedAssetUrls.length > 0 && (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 flex items-center justify-between gap-3 text-xs shadow-md animate-in fade-in">
            <div className="flex items-center gap-2">
              <span className="font-bold text-emerald-400">
                {selectedAssetUrls.length} {selectedAssetUrls.length === 1 ? 'asset' : 'assets'} selected
              </span>
              <span className="opacity-50">&middot;</span>
              <span className="text-[11px] opacity-75">Selected across sets / renders</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDispatchType('photo');
                  const newAssets = selectedAssetUrls.map((a) => ({
                    dataUrl: a.url,
                    name: a.name,
                    size: 500000,
                    type: 'photo'as const,
                    mimeType: 'image/png',
                    preview: a.url,
                  }));
                  setDispatchAssets((prev) => [...prev, ...newAssets]);
                  setDispatchFiles(newAssets);
                  if (selectedAssetUrls[0]?.userId) setDispatchRecipientId(selectedAssetUrls[0].userId);
                  setAdminRequestsTab('send');
                  setActiveTab('requests');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 transition shadow cursor-pointer text-xs"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send to User ({selectedAssetUrls.length})</span>
              </button>

              <button
                type="button"
                disabled={bundlingZip}
                onClick={() => void handleBundleAssetsToZip(selectedAssetUrls, selectedAssetUrls[0]?.userId, selectedAssetUrls[0]?.userEmail)}
                className="px-3.5 py-1.5 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white font-bold flex items-center gap-1.5 transition shadow cursor-pointer text-xs"
              >
                <FileArchive className="w-3.5 h-3.5" />
                <span>{bundlingZip ? 'Compressing…' : `Bundle ZIP (${selectedAssetUrls.length})`}</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedAssetUrls([])}
                className="px-3 py-1.5 rounded-xl border border-white/20 hover:bg-white/10 text-white text-xs transition cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {/* Tab 1: User Sets Grid */}
        {userSetsSubTab === 'sets' && (
          <div className="space-y-4">
            {filteredSets.length === 0 ? (
              <div className="text-center py-12 opacity-50 text-xs">
                {adminUploadSetsLoading ? 'Loading user sets...' : 'No user sets found matching the selected filter.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredSets.map((s) => (
                  <div key={s.id} className={cardClass}>
                    <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-[#e5373f]">Set #{s.setNumber}</span>
                        <span className="opacity-50">&middot;</span>
                        <span className="truncate max-w-[160px] opacity-80"title={s.userEmail}>{s.userEmail || 'Unknown User'}</span>
                      </div>
                      <span className="text-[10px] opacity-50">{new Date(s.createdAt).toLocaleDateString()}</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 mb-3">
                      {/* Cloth Image */}
                      <div className="relative aspect-[3/4] rounded-xl overflow-hidden border border-white/10 bg-black/40">
                        {s.clothUrl ? (
                          <>
                            <img src={s.clothUrl} alt={s.clothName} className="w-full h-full object-cover" />
                            <div
                              className="absolute top-1.5 left-1.5 z-10"
                              onClick={() => {
                                const url = s.clothUrl;
                                setSelectedAssetUrls((prev) =>
                                  prev.some((a) => a.url === url)
                                    ? prev.filter((a) => a.url !== url)
                                    : [...prev, { url, name: s.clothName || `garment-set-${s.setNumber}.png`, userId: s.userId, userEmail: s.userEmail }]
                                );
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedAssetUrls.some((a) => a.url === s.clothUrl)}
                                onChange={() => { }}
                                className="w-4 h-4 rounded border-gray-400 text-emerald-600 focus:ring-0 cursor-pointer"
                              />
                            </div>
                            <span className="absolute bottom-1 inset-x-1 rounded bg-black/75 px-1 py-0.5 text-[9px] text-white truncate text-center">
                              {s.clothName || 'Garment'}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleUseAssetInDelivery(s.clothUrl, s.clothName || `Garment Set #${s.setNumber}`, s.userId, s.userEmail)}
                              className="absolute top-1 right-1 rounded-full bg-[#e5373f] p-1 text-white shadow hover:bg-[#d42d35] transition text-[9px]"
                              title="Send this garment in delivery"
                            >
                              <Send className="w-2.5 h-2.5" />
                            </button>
                          </>
                        ) : (
                          <div className="h-full flex items-center justify-center text-[10px] opacity-40">No Garment</div>
                        )}
                      </div>

                      {/* Model Image */}
                      <div className="relative aspect-[3/4] rounded-xl overflow-hidden border border-white/10 bg-black/40">
                        {s.modelUrl ? (
                          <>
                            <img src={s.modelUrl} alt={s.modelName} className="w-full h-full object-cover" />
                            <div
                              className="absolute top-1.5 left-1.5 z-10"
                              onClick={() => {
                                const url = s.modelUrl;
                                setSelectedAssetUrls((prev) =>
                                  prev.some((a) => a.url === url)
                                    ? prev.filter((a) => a.url !== url)
                                    : [...prev, { url, name: s.modelName || `model-set-${s.setNumber}.png`, userId: s.userId, userEmail: s.userEmail }]
                                );
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedAssetUrls.some((a) => a.url === s.modelUrl)}
                                onChange={() => { }}
                                className="w-4 h-4 rounded border-gray-400 text-emerald-600 focus:ring-0 cursor-pointer"
                              />
                            </div>
                            <span className="absolute bottom-1 inset-x-1 rounded bg-black/75 px-1 py-0.5 text-[9px] text-white truncate text-center">
                              {s.modelName || 'Model'}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleUseAssetInDelivery(s.modelUrl, s.modelName || `Model Set #${s.setNumber}`, s.userId, s.userEmail)}
                              className="absolute top-1 right-1 rounded-full bg-[#e5373f] p-1 text-white shadow hover:bg-[#d42d35] transition text-[9px]"
                              title="Send this model in delivery"
                            >
                              <Send className="w-2.5 h-2.5" />
                            </button>
                          </>
                        ) : (
                          <div className="h-full flex items-center justify-center text-[10px] opacity-40">No Model</div>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-2 pt-1 border-t border-white/5">
                      <button
                        type="button"
                        onClick={() => handleUseAssetInDelivery(s.clothUrl || s.modelUrl, `Set #${s.setNumber} Assets`, s.userId, s.userEmail)}
                        className="flex-1 py-1.5 px-2 rounded-xl bg-[#e5373f]/20 border border-[#e5373f]/40 hover:bg-[#e5373f]/30 text-[#ff8f95] text-[11px] font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                        <span>Send to User</span>
                      </button>

                      {s.clothUrl && s.modelUrl && (
                        <button
                          type="button"
                          disabled={bundlingZip}
                          onClick={() => void handleBundleAssetsToZip([
                            { url: s.clothUrl, name: `${s.clothName || 'garment'}.png` },
                            { url: s.modelUrl, name: `${s.modelName || 'model'}.png` }
                          ], s.userId, s.userEmail)}
                          className="py-1.5 px-3 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                          title="Bundle garment and model into a ZIP and dispatch"
                        >
                          <FileArchive className="w-3 h-3" />
                          <span>ZIP &amp; Send</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Generated Renders Grid */}
        {userSetsSubTab === 'renders' && (
          <div className="space-y-4">
            {filteredGens.length === 0 ? (
              <div className="text-center py-12 opacity-50 text-xs">
                {generationsLoading ? 'Loading generations...' : 'No completed renders found.'}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {(() => {
                  const seenRenderKeys = new Set<string>();
                  const uniqueRenders = filteredGens.filter((g) => {
                    const targetUrl = g.url || g.highResUrl || g.remoteUrl || g.outputUrl;
                    if (!targetUrl || failedRenderIds.has(g.id)) return false;
                    const norm = normalizeRenderUrl(targetUrl);
                    if (seenRenderKeys.has(targetUrl) || (norm && norm.length > 5 && seenRenderKeys.has(norm))) return false;
                    seenRenderKeys.add(targetUrl);
                    if (norm && norm.length > 5) seenRenderKeys.add(norm);
                    return true;
                  });

                  return uniqueRenders.map((g) => {
                    const targetUrl = g.url || g.highResUrl || g.remoteUrl || g.outputUrl;
                    if (!targetUrl) return null;
                    const selected = selectedAssetUrls.some((a) => a.url === targetUrl);
                    return (
                      <div key={g.id} className={`group relative rounded-2xl overflow-hidden border transition flex flex-col ${selected ? 'border-emerald-500 ring-2 ring-emerald-500/50' : 'border-white/10'
                        } bg-black/40`}>
                        <div className="aspect-[3/4] relative overflow-hidden">
                          <img
                            src={resolveImageUrl(targetUrl)}
                            alt={g.prompt || 'Render'}
                            loading="lazy"
                            onError={() => setFailedRenderIds((prev) => new Set(prev).add(g.id))}
                            className="w-full h-full object-cover transition duration-300 group-hover:scale-105"
                          />
                          {Boolean(g.isEdited || g.type === 'edit' || (g.prompt && /\b(edit|edited|option b)\b/i.test(g.prompt))) && (
                            <span className="absolute bottom-1.5 left-1.5 rounded-md bg-amber-400 text-black px-1.5 py-0.5 text-[8.5px] font-black uppercase tracking-wider shadow-md z-10 border border-amber-300">
                               EDITED
                            </span>
                          )}

                          {/* Checkbox */}
                          <div
                            className="absolute top-1.5 right-1.5 z-10"
                            onClick={() => {
                              setSelectedAssetUrls((prev) =>
                                prev.some((a) => a.url === targetUrl)
                                  ? prev.filter((a) => a.url !== targetUrl)
                                  : [...prev, { url: targetUrl, name: `render-${g.id}.png`, userId: g.userId, userEmail: g.userEmail }]
                              );
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => { }}
                              className="w-4 h-4 rounded border-gray-400 text-emerald-600 focus:ring-0 cursor-pointer"
                            />
                          </div>

                          <span className="absolute top-1.5 left-1.5 rounded-full bg-black/80 px-2 py-0.5 text-[9px] font-bold text-white truncate max-w-[120px]">
                            {g.userEmail ? g.userEmail.split('@')[0] : 'User'}
                          </span>
                        </div>
                        <div className="p-2 space-y-1 bg-black/60 text-xs flex-1 flex flex-col justify-between">
                          <div>
                            {g.isManualUpload && (
                              <span className="inline-block px-1.5 py-0.5 mb-1 rounded text-[9px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/30">
                                Uploaded Asset
                              </span>
                            )}
                            <p className="text-[10px] font-medium text-white/90 truncate">{g.prompt || 'Studio Pose Render'}</p>
                            <p className="text-[9px] text-white/50">{new Date(g.createdAt).toLocaleDateString()}</p>
                          </div>
                          <div className="flex items-center gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => handleUseAssetInDelivery(targetUrl, g.prompt || 'Fashion Studio Render', g.userId, g.userEmail)}
                              className="flex-1 py-1 rounded-lg bg-[#e5373f] hover:bg-[#d42d35] text-white text-[10px] font-bold flex items-center justify-center gap-1 transition cursor-pointer"
                              title="Dispatch this render to client"
                            >
                              <Send className="w-2.5 h-2.5" />
                              <span>Send</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void downloadDirectFile(targetUrl, `pixeljadu-${g.id}.png`)}
                              className="p-1 rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 text-white transition cursor-pointer"
                              title="Download render"
                            >
                              <Download className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPhotoshootsTab = () => {
    const queriedUsers = usersList.filter((u) => u.photoshootOffer?.status === 'queried');
    const filteredUsers = usersList.filter((u) => {
      if (photoshootFilter === 'queries') return u.photoshootOffer?.status === 'queried';
      if (photoshootFilter === 'pending') return u.photoshootOffer?.status === 'pending';
      if (photoshootFilter === 'agreed') return u.photoshootOffer?.status === 'agreed';
      return true;
    });

    return (
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-black tracking-tight flex items-center gap-2">
              <Camera className="w-5 h-5 text-[#e5373f]" />
              <span>Photoshoot Quotas &amp; Client Inquiries</span>
            </h2>
            <p className="text-xs opacity-60 mt-0.5">
              Review and edit photoshoot limits (5 poses per photoshoot) per user account. Propose increments; users receive a notification to agree or submit a query.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {(['all', 'queries', 'pending', 'agreed'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setPhotoshootFilter(f)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold capitalize transition cursor-pointer ${photoshootFilter === f
                  ? 'bg-[#e5373f] text-white shadow'
                  : isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
              >
                {f === 'queries' ? `Queries (${queriedUsers.length})` : f}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadUsers()}
              className="p-1.5 rounded-xl border border-white/10 hover:bg-white/10 transition cursor-pointer"
              title="Refresh Users"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* User Quotas Cards */}
        {filteredUsers.length === 0 ? (
          <div className="text-center py-16 opacity-50 text-xs">
            No clients match the selected filter.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredUsers.map((u) => {
              const currentQuota = u.photoshoots || u.maxModels || 20;
              const usedPhotoshoots = typeof u.photoshootsDone === 'number' ? u.photoshootsDone : Math.floor((u.modelsGenerated || 0) / 5);
              const currentVideoQuota = typeof u.maxVideos === 'number' ? u.maxVideos : 15;
              const usedVideos = typeof u.videosGenerated === 'number' ? u.videosGenerated : 0;
              const offer = u.photoshootOffer;
              const isEditing = quotaEditUserId === u.id;
              const mailDraft = quotaEmailDrafts[u.id] || {
                notifyEmail: u.notifyEmail || u.email || '',
                sendEmail: true,
                subject: '',
                body: '',
                expanded: false,
              };

              const boxClass = isLight
                ? 'mt-3 p-3.5 rounded-2xl bg-slate-50 border border-[#2563EB]/30 space-y-3 text-slate-900'
                : 'mt-3 p-3.5 rounded-2xl bg-white/5 border border-white/10 space-y-3 text-white';
              const stepBtnClass = isLight
                ? 'w-6 h-6 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-xs flex items-center justify-center cursor-pointer transition shadow-sm'
                : 'w-6 h-6 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold text-xs flex items-center justify-center cursor-pointer transition shadow-sm';
              const numInputClass = isLight
                ? 'w-14 text-center rounded-lg bg-white border border-slate-300 text-xs font-bold py-1 focus:outline-none focus:border-emerald-600'
                : 'w-14 text-center rounded-lg bg-black/70 border border-white/20 text-xs font-bold py-1 focus:outline-none focus:border-emerald-500';
              const labelClass = isLight ? 'text-[11px] font-semibold text-slate-700' : 'text-[11px] font-semibold text-slate-300';
              const dividerClass = isLight ? 'border-[#2563EB]/30' : 'border-white/10';

              return (
                <div key={u.id} className={`${cardClass} space-y-3 flex flex-col justify-between`}>
                  <div>
                    {/* Header: User & Tier */}
                    <div className={`flex items-center justify-between pb-2 border-b text-xs ${dividerClass}`}>
                      <div className="truncate max-w-[190px]">
                        <p className={`font-bold truncate ${isLight ? 'text-slate-900' : 'text-white'}`}>{u.email}</p>
                        <p className={`text-[10px] truncate ${isLight ? 'text-slate-500' : 'text-white/60'}`}>{u.name || 'Client'}</p>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase ${u.tier === 'ultra' ? (isLight ? 'bg-[#C9A468]/20 text-[#E7CFA4] border border-[#C9A468]/40' : 'bg-[#C9A468]/15 text-[#E7CFA4] border border-[#C9A468]/40') :
                        u.tier === 'pro' ? (isLight ? 'bg-blue-100 text-blue-800 border border-blue-300' : 'bg-blue-500/20 text-blue-300 border border-blue-500/30') :
                          u.tier === 'ondemand' ? (isLight ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30') :
                            (isLight ? 'bg-[#2563EB] text-white' : 'bg-white/10 text-white/60')
                        }`}>
                        {u.tier || 'free'}
                      </span>
                    </div>

                    {/* Stats & Progress Controls */}
                    <div className={boxClass}>
                      <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>
                         Photoshoot Quota
                      </p>
                      {/* Delivered Photoshoots Stepper & Input */}
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className={labelClass}>Delivered (Done):</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const draft = photoshootDrafts[u.id] || { done: usedPhotoshoots, quota: currentQuota };
                              setPhotoshootDrafts((prev) => ({ ...prev, [u.id]: { ...draft, done: Math.max(0, draft.done - 1) } }));
                            }}
                            className={stepBtnClass}
                            title="Decrease delivered count"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={photoshootDrafts[u.id]?.done ?? usedPhotoshoots}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value));
                              const draft = photoshootDrafts[u.id] || { done: usedPhotoshoots, quota: currentQuota };
                              setPhotoshootDrafts((prev) => ({ ...prev, [u.id]: { ...draft, done: val } }));
                            }}
                            className={`${numInputClass} ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const draft = photoshootDrafts[u.id] || { done: usedPhotoshoots, quota: currentQuota };
                              setPhotoshootDrafts((prev) => ({ ...prev, [u.id]: { ...draft, done: draft.done + 1 } }));
                            }}
                            className={stepBtnClass}
                            title="Increase delivered count"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Total Plan Quota Input */}
                      <div className={`flex items-center justify-between text-xs gap-2 pt-1.5 border-t ${dividerClass}`}>
                        <span className={labelClass}>Total Quota:</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            value={photoshootDrafts[u.id]?.quota ?? currentQuota}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value));
                              const draft = photoshootDrafts[u.id] || { done: usedPhotoshoots, quota: currentQuota };
                              setPhotoshootDrafts((prev) => ({ ...prev, [u.id]: { ...draft, quota: val } }));
                            }}
                            className={`w-24 text-center rounded-lg border text-xs font-bold py-1 focus:outline-none ${isLight ? 'bg-white border-slate-300 text-amber-700 focus:border-amber-600' : 'bg-black/70 border-white/20 text-amber-300 focus:border-amber-500'}`}
                            title="Set custom photoshoot quota"
                          />
                          <span className={`text-[10px] ${isLight ? 'text-slate-500' : 'text-white/50'}`}>shoots</span>
                        </div>
                      </div>

                      {/* Video Quota Section */}
                      <div className={`pt-2 border-t space-y-2 ${dividerClass}`}>
                        <p className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? 'text-sky-700' : 'text-sky-400'}`}>
                           Video Quota
                        </p>
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className={labelClass}>Videos Done:</span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const vd = videoDrafts[u.id] || { done: usedVideos, quota: currentVideoQuota };
                                setVideoDrafts((prev) => ({ ...prev, [u.id]: { ...vd, done: Math.max(0, vd.done - 1) } }));
                              }}
                              className={stepBtnClass}
                            >
                              -
                            </button>
                            <input
                              type="number"
                              min="0"
                              value={videoDrafts[u.id]?.done ?? usedVideos}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value));
                                const vd = videoDrafts[u.id] || { done: usedVideos, quota: currentVideoQuota };
                                setVideoDrafts((prev) => ({ ...prev, [u.id]: { ...vd, done: val } }));
                              }}
                              className={`${numInputClass} ${isLight ? 'text-sky-700' : 'text-sky-400'}`}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const vd = videoDrafts[u.id] || { done: usedVideos, quota: currentVideoQuota };
                                setVideoDrafts((prev) => ({ ...prev, [u.id]: { ...vd, done: vd.done + 1 } }));
                              }}
                              className={stepBtnClass}
                            >
                              +
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className={labelClass}>Video Quota:</span>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min="0"
                              value={videoDrafts[u.id]?.quota ?? currentVideoQuota}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value));
                                const vd = videoDrafts[u.id] || { done: usedVideos, quota: currentVideoQuota };
                                setVideoDrafts((prev) => ({ ...prev, [u.id]: { ...vd, quota: val } }));
                              }}
                              className={`w-24 text-center rounded-lg border text-xs font-bold py-1 focus:outline-none ${isLight ? 'bg-white border-slate-300 text-sky-700 focus:border-sky-600' : 'bg-black/70 border-white/20 text-sky-300 focus:border-sky-500'}`}
                            />
                            <span className={`text-[10px] ${isLight ? 'text-slate-500' : 'text-white/50'}`}>videos</span>
                          </div>
                        </div>
                      </div>

                      {/* Remaining Calculation Badge & Mail Settings */}
                      {(() => {
                        const activeDone = photoshootDrafts[u.id]?.done ?? usedPhotoshoots;
                        const activeQuota = photoshootDrafts[u.id]?.quota ?? currentQuota;
                        const activeLeft = Math.max(0, activeQuota - activeDone);
                        const activeVDone = videoDrafts[u.id]?.done ?? usedVideos;
                        const activeVQuota = videoDrafts[u.id]?.quota ?? currentVideoQuota;
                        const activeVLeft = Math.max(0, activeVQuota - activeVDone);
                        const isSaving = savingPhotoshootUserId === u.id;
                        const isSaved = savedPhotoshootUserId === u.id;
                        const isDirty =
                          (photoshootDrafts[u.id] !== undefined && (photoshootDrafts[u.id].done !== usedPhotoshoots || photoshootDrafts[u.id].quota !== currentQuota)) ||
                          (videoDrafts[u.id] !== undefined && (videoDrafts[u.id].done !== usedVideos || videoDrafts[u.id].quota !== currentVideoQuota));

                        return (
                          <div className={`space-y-2.5 pt-2 border-t ${dividerClass}`}>
                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                              <div className="space-y-0.5">
                                <div className={`font-bold ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>
                                  {activeLeft} photoshoots remaining
                                </div>
                                <div className={`font-bold ${isLight ? 'text-sky-700' : 'text-sky-400'}`}>
                                  {activeVLeft} videos remaining
                                </div>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setPhotoshootDrafts((prev) => ({ ...prev, [u.id]: { done: activeDone + 1, quota: activeQuota } }))}
                                  className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer transition ${isLight ? 'bg-[#2563EB] text-white border-emerald-300 hover:bg-emerald-200 text-emerald-800' : 'bg-emerald-600/30 border-emerald-500/40 hover:bg-emerald-600/50 text-emerald-300'}`}
                                  title="Quick +1 Photoshoot"
                                >
                                  +1 Shoot
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setVideoDrafts((prev) => ({ ...prev, [u.id]: { done: activeVDone + 1, quota: activeVQuota } }))}
                                  className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer transition ${isLight ? 'bg-sky-100 border-sky-300 hover:bg-sky-200 text-sky-800' : 'bg-sky-600/30 border-sky-500/40 hover:bg-sky-600/50 text-sky-300'}`}
                                  title="Quick +1 Video"
                                >
                                  +1 Video
                                </button>
                              </div>
                            </div>

                            {/* Notification Mail Option (Set / Edit Mail + Auto-Send) */}
                            <div className={`rounded-xl border p-2.5 space-y-1.5 ${isLight ? 'bg-white border-[#2563EB]/30' : 'bg-black/30 border-white/10'}`}>
                              <div className="flex items-center justify-between gap-2">
                                <label className="flex items-center gap-1.5 cursor-pointer text-[11px] font-semibold">
                                  <input
                                    type="checkbox"
                                    checked={mailDraft.sendEmail}
                                    onChange={(e) =>
                                      setQuotaEmailDrafts((prev) => ({
                                        ...prev,
                                        [u.id]: { ...mailDraft, sendEmail: e.target.checked },
                                      }))
                                    }
                                    className="rounded accent-emerald-600"
                                  />
                                  <span>Auto-send Email on Save</span>
                                </label>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setQuotaEmailDrafts((prev) => ({
                                      ...prev,
                                      [u.id]: { ...mailDraft, expanded: !mailDraft.expanded },
                                    }))
                                  }
                                  className="text-[10px] font-semibold text-[#e5373f] hover:underline cursor-pointer"
                                >
                                  {mailDraft.expanded ? 'Hide Mail' : 'Edit Mail'}
                                </button>
                              </div>
                              <input
                                type="email"
                                value={mailDraft.notifyEmail}
                                onChange={(e) =>
                                  setQuotaEmailDrafts((prev) => ({
                                    ...prev,
                                    [u.id]: { ...mailDraft, notifyEmail: e.target.value },
                                  }))
                                }
                                placeholder="Recipient email address..."
                                className={`w-full rounded-lg border px-2 py-1 text-[11px] focus:outline-none ${isLight ? 'bg-slate-50 border-slate-300 text-slate-900' : 'bg-black/60 border-white/15 text-white'}`}
                              />
                              {mailDraft.expanded && (
                                <div className="space-y-1.5 pt-1">
                                  <input
                                    type="text"
                                    value={mailDraft.subject}
                                    onChange={(e) =>
                                      setQuotaEmailDrafts((prev) => ({
                                        ...prev,
                                        [u.id]: { ...mailDraft, subject: e.target.value },
                                      }))
                                    }
                                    placeholder="Custom email subject (optional)"
                                    className={`w-full rounded-lg border px-2 py-1 text-[11px] focus:outline-none ${isLight ? 'bg-slate-50 border-slate-300 text-slate-900' : 'bg-black/60 border-white/15 text-white'}`}
                                  />
                                  <textarea
                                    rows={2}
                                    value={mailDraft.body}
                                    onChange={(e) =>
                                      setQuotaEmailDrafts((prev) => ({
                                        ...prev,
                                        [u.id]: { ...mailDraft, body: e.target.value },
                                      }))
                                    }
                                    placeholder="Optional custom note inside the email..."
                                    className={`w-full rounded-lg border px-2 py-1 text-[11px] focus:outline-none resize-none ${isLight ? 'bg-slate-50 border-slate-300 text-slate-900' : 'bg-black/60 border-white/15 text-white'}`}
                                  />
                                </div>
                              )}
                            </div>

                            {/* Prominent Save Button */}
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={async () => {
                                const targetId = u.id || (u as any)._id || u.email;
                                setSavingPhotoshootUserId(targetId);
                                try {
                                  const res = await api.updateUserPhotoshootsProgress(targetId, activeDone, activeQuota, u.email, {
                                    videosDone: activeVDone,
                                    maxVideos: activeVQuota,
                                    notifyEmail: mailDraft.notifyEmail,
                                    sendEmail: mailDraft.sendEmail,
                                    emailSubject: mailDraft.subject,
                                    emailBody: mailDraft.body,
                                    sendNotification: true,
                                  });
                                  setUsersList((prev) =>
                                    prev.map((usr) =>
                                      usr.id === targetId || (usr as any)._id === targetId || usr.email === u.email
                                        ? {
                                          ...usr,
                                          photoshootsDone: res.photoshootsDone ?? activeDone,
                                          photoshoots: res.photoshoots ?? activeQuota,
                                          photoshootsLeft: res.photoshootsLeft ?? activeLeft,
                                          videosGenerated: res.videosGenerated ?? activeVDone,
                                          maxVideos: res.maxVideos ?? activeVQuota,
                                          notifyEmail: res.notifyEmail ?? mailDraft.notifyEmail,
                                        }
                                        : usr
                                    )
                                  );
                                  setSavedPhotoshootUserId(targetId);
                                  setTimeout(() => setSavedPhotoshootUserId((curr) => (curr === targetId ? null : curr)), 3500);
                                  if (mailDraft.sendEmail && res.emailError) {
                                    alert(`Quota saved & user notified in panel, but email failed: ${res.emailError}`);
                                  }
                                } catch (err: any) {
                                  alert(err?.message || 'Failed to update quota');
                                } finally {
                                  setSavingPhotoshootUserId(null);
                                }
                              }}
                              className={`w-full py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition shadow cursor-pointer ${isSaved
                                ? 'bg-emerald-600 text-white'
                                : isDirty
                                  ? 'bg-[#e5373f] hover:bg-[#d42d35] text-white ring-2 ring-[#e5373f]/40'
                                  : isLight
                                    ? 'bg-slate-800 hover:bg-slate-900 text-white'
                                    : 'bg-white/10 hover:bg-white/20 text-white'
                                }`}
                            >
                              {isSaving ? (
                                <span>Saving &amp; Notifying…</span>
                              ) : isSaved ? (
                                <span>✓ Saved, Emailed &amp; Notified!</span>
                              ) : (
                                <span>Save Quota &amp; Notify User</span>
                              )}
                            </button>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Offer Status & Client Query */}
                    {offer && (
                      <div className="mt-3 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="opacity-60">Offer Status:</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${offer.status === 'queried' ? 'bg-red-500/20 text-red-300 border border-red-500/40' :
                            offer.status === 'agreed' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' :
                              'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            }`}>
                            {offer.status === 'queried' ? 'Client Question' : offer.status}
                          </span>
                        </div>

                        {offer.status === 'queried' && offer.userQuery && (
                          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                            <p className="font-bold text-[10px] uppercase text-red-400">Client Inquired:</p>
                            <p className="text-[11px] mt-0.5 opacity-90 italic">"{offer.userQuery}"</p>
                          </div>
                        )}
                        {offer.status === 'pending' && (
                          <p className="text-[10px] opacity-60">
                            Proposed quota: <strong>{offer.newQuota}</strong> (waiting for client response)
                          </p>
                        )}
                        {offer.status === 'agreed' && (
                          <p className="text-[10px] text-emerald-400 font-medium">
                            ✓ Client agreed to {offer.newQuota} photoshoots.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inline Editor or Action Button */}
                  <div className="pt-2 border-t border-white/10">
                    {isEditing ? (
                      <div className="space-y-2 p-2.5 rounded-xl bg-black/40 border border-white/10 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[10px] opacity-60">New Quota:</label>
                          <input
                            type="number"
                            min="1"
                            max="500"
                            value={quotaEditValue}
                            onChange={(e) => setQuotaEditValue(Number(e.target.value))}
                            className="w-20 rounded-lg border border-white/20 bg-black/60 px-2 py-1 text-xs text-white text-right"
                          />
                        </div>
                        <input
                          type="text"
                          placeholder="Optional note for client..."
                          value={quotaEditNote}
                          onChange={(e) => setQuotaEditNote(e.target.value)}
                          className="w-full rounded-lg border border-white/20 bg-black/60 px-2 py-1 text-[11px] text-white placeholder:text-white/40"
                        />
                        <div className="flex items-center justify-end gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => setQuotaEditUserId(null)}
                            className="px-2.5 py-1 rounded-lg border border-white/20 hover:bg-white/10 text-[10px] transition cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={quotaUpdating}
                            onClick={async () => {
                              setQuotaUpdating(true);
                              try {
                                const targetId = u.id || (u as any)._id || u.email;
                                const res = await api.updateUserPhotoshoots(targetId, quotaEditValue, quotaEditNote);
                                setUsersList((prev) =>
                                  prev.map((usr) => (usr.id === targetId || (usr as any)._id === targetId || usr.email === u.email ? { ...usr, photoshootOffer: res.photoshootOffer } : usr))
                                );
                                setQuotaEditUserId(null);
                                setQuotaEditNote('');
                                alert(`Photoshoot quota offer of ${quotaEditValue} sent to user.`);
                              } catch (err: any) {
                                alert(err.message || 'Failed to update photoshoot quota.');
                              } finally {
                                setQuotaUpdating(false);
                              }
                            }}
                            className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[10px] transition cursor-pointer"
                          >
                            {quotaUpdating ? 'Sending…' : 'Send Offer'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setQuotaEditUserId(u.id);
                          setQuotaEditValue(currentQuota);
                          setQuotaEditNote('');
                        }}
                        className="w-full py-1.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#e5373f]" />
                        <span>Edit / Offer Quota</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderAssetPickerModal = () => {
    const userEmails = Array.from(new Set([
      ...adminUploadSetsList.map((s) => s.userEmail).filter(Boolean),
      ...generationsList.map((g) => g.userEmail).filter(Boolean)
    ]));

    const filteredSets = adminUploadSetsList.filter((s) => {
      const matchUser = userSetsFilterUser === 'all' || s.userEmail === userSetsFilterUser;
      const q = assetPickerSearch.trim().toLowerCase();
      const matchSearch = !q || (s.clothName?.toLowerCase().includes(q) || s.modelName?.toLowerCase().includes(q) || s.userEmail?.toLowerCase().includes(q) || s.prompt?.toLowerCase().includes(q));
      return matchUser && matchSearch;
    });

    const filteredGens = generationsList.filter((g) => {
      const hasUrl = Boolean(g.url || g.outputUrl || g.remoteUrl || g.highResUrl);
      const matchUser = userSetsFilterUser === 'all' || g.userEmail === userSetsFilterUser;
      const q = assetPickerSearch.trim().toLowerCase();
      const matchSearch = !q || (g.prompt?.toLowerCase().includes(q) || g.userEmail?.toLowerCase().includes(q) || g.userName?.toLowerCase().includes(q) || g.id?.toLowerCase().includes(q));
      return hasUrl && matchUser && matchSearch;
    });

    const isSelected = (url: string) => selectedAssetUrls.some((a) => a.url === url);
    const toggleSelect = (asset: { url: string; name: string; userId?: string; userEmail?: string }) => {
      setSelectedAssetUrls((prev) =>
        isSelected(asset.url) ? prev.filter((a) => a.url !== asset.url) : [...prev, asset]
      );
    };

    return (
      <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/85 p-3 sm:p-6 backdrop-blur-md animate-in fade-in duration-150">
        <div className={`w-full max-w-5xl max-h-[92vh] rounded-2xl border shadow-2xl overflow-hidden flex flex-col select-none ${isLight ? 'bg-white border-zinc-200 text-zinc-900' : 'bg-[#0e0e12] border-zinc-800 text-zinc-100'
          }`}>
          {/* Header */}
          <div className="flex items-center justify-between p-4 sm:p-5 border-b border-white/10">
            <div className="flex items-center gap-3">
              <span className="p-2.5 rounded-xl bg-[#C9A468]/15 border border-[#C9A468]/40 text-[#E7CFA4]">
                <Package className="w-5 h-5" />
              </span>
              <div>
                <h3 className="text-base font-bold">Pick Asset from User Sets &amp; Generated Renders</h3>
                <p className="text-xs opacity-60">Click any image to select it for delivery, or check multiple to bundle into a ZIP.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => { setShowAssetPickerModal(false); setSelectedAssetUrls([]); }}
              className="p-2 rounded-xl border border-white/10 hover:bg-white/10 transition text-sm cursor-pointer"
            >
              ✕
            </button>
          </div>

          {/* Subtabs & Filters */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-4 border-b border-white/10 bg-black/20">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAssetPickerSubTab('sets')}
                className={`key-press px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${assetPickerSubTab === 'sets'
                  ? 'bg-[#e5373f] text-white shadow-sm'
                  : isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                  }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>User Sets ({filteredSets.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setAssetPickerSubTab('renders')}
                className={`key-press px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${assetPickerSubTab === 'renders'
                  ? 'bg-[#e5373f] text-white shadow-sm'
                  : isLight ? 'bg-gray-100 text-gray-700 hover:bg-[#2563EB] text-white' : 'bg-[var(--ink-2)] text-[var(--text-hi)] hover:bg-[var(--ink-3)]'
                  }`}
              >
                <Film className="w-3.5 h-3.5" />
                <span>Renders ({filteredGens.length})</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={userSetsFilterUser}
                onChange={(e) => setUserSetsFilterUser(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/50 px-3 py-1.5 text-xs text-white focus:outline-none"
              >
                <option value="all">All Users ({userEmails.length})</option>
                {userEmails.map((email) => (
                  <option key={email} value={email}>{email}</option>
                ))}
              </select>

              <input
                type="text"
                placeholder="Search..."
                value={assetPickerSearch}
                onChange={(e) => setAssetPickerSearch(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/50 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none w-36 sm:w-48"
              />
            </div>
          </div>

          {/* Modal Body: Scrollable Grid */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5">
            {assetPickerSubTab === 'sets' ? (
              filteredSets.length === 0 ? (
                <div className="py-16 text-center opacity-50 text-xs">No upload sets found.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {filteredSets.map((s) => (
                    <div key={s.id} className="p-3 rounded-2xl border border-white/10 bg-white/[0.03] space-y-2">
                      <div className="flex items-center justify-between text-[11px] opacity-75">
                        <span className="font-bold text-[#e5373f]">Set #{s.setNumber}</span>
                        <span className="truncate max-w-[140px]">{s.userEmail}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {s.clothUrl && (
                          <div
                            onClick={() => toggleSelect({ url: s.clothUrl, name: `${s.clothName || 'garment'}.png`, userId: s.userId, userEmail: s.userEmail })}
                            className={`group relative aspect-[3/4] rounded-xl overflow-hidden border cursor-pointer transition ${isSelected(s.clothUrl) ? 'ring-2 ring-[#e5373f] border-[#e5373f]' : 'border-white/10 hover:border-white/30'
                              }`}
                          >
                            <img src={s.clothUrl} alt={s.clothName} className="w-full h-full object-cover" />
                            <span className="absolute bottom-1 inset-x-1 rounded bg-black/75 px-1 py-0.5 text-[8px] text-white truncate text-center">
                              {s.clothName || 'Garment'}
                            </span>
                            <div className="absolute top-1 left-1">
                              <input type="checkbox"checked={isSelected(s.clothUrl)} readOnly className="rounded text-[#e5373f]" />
                            </div>
                          </div>
                        )}
                        {s.modelUrl && (
                          <div
                            onClick={() => toggleSelect({ url: s.modelUrl, name: `${s.modelName || 'model'}.png`, userId: s.userId, userEmail: s.userEmail })}
                            className={`group relative aspect-[3/4] rounded-xl overflow-hidden border cursor-pointer transition ${isSelected(s.modelUrl) ? 'ring-2 ring-[#e5373f] border-[#e5373f]' : 'border-white/10 hover:border-white/30'
                              }`}
                          >
                            <img src={s.modelUrl} alt={s.modelName} className="w-full h-full object-cover" />
                            <span className="absolute bottom-1 inset-x-1 rounded bg-black/75 px-1 py-0.5 text-[8px] text-white truncate text-center">
                              {s.modelName || 'Model'}
                            </span>
                            <div className="absolute top-1 left-1">
                              <input type="checkbox"checked={isSelected(s.modelUrl)} readOnly className="rounded text-[#e5373f]" />
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => handleUseAssetInDelivery(s.clothUrl || s.modelUrl, `Set #${s.setNumber} Garment`, s.userId, s.userEmail)}
                          className="flex-1 py-1 rounded-lg bg-[#e5373f]/20 hover:bg-[#e5373f]/30 border border-[#e5373f]/40 text-[#ff8f95] text-[10px] font-bold cursor-pointer"
                        >
                          Pick for Delivery
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : (
              filteredGens.length === 0 ? (
                <div className="py-16 text-center opacity-50 text-xs">No completed renders found.</div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {(() => {
                    const seenPickerKeys = new Set<string>();
                    const uniquePickerRenders = filteredGens.filter((g) => {
                      const targetUrl = g.url || g.highResUrl || g.remoteUrl || g.outputUrl;
                      if (!targetUrl || failedRenderIds.has(g.id)) return false;
                      const norm = normalizeRenderUrl(targetUrl);
                      if (seenPickerKeys.has(targetUrl) || (norm && norm.length > 5 && seenPickerKeys.has(norm))) return false;
                      seenPickerKeys.add(targetUrl);
                      if (norm && norm.length > 5) seenPickerKeys.add(norm);
                      return true;
                    });

                    return uniquePickerRenders.map((g) => {
                      const targetUrl = g.url || g.highResUrl || g.remoteUrl || g.outputUrl;
                      if (!targetUrl) return null;
                      const checked = isSelected(targetUrl);
                      return (
                        <div
                          key={g.id}
                          onClick={() => toggleSelect({ url: targetUrl, name: `render_${g.id}.png`, userId: g.userId, userEmail: g.userEmail })}
                          className={`group relative aspect-[3/4] rounded-2xl overflow-hidden border cursor-pointer transition flex flex-col ${checked ? 'ring-2 ring-[#e5373f] border-[#e5373f]' : 'border-white/10 hover:border-white/30'
                            }`}
                        >
                          <img
                            src={resolveImageUrl(targetUrl)}
                            alt={g.prompt || 'Render'}
                            loading="lazy"
                            onError={() => setFailedRenderIds((prev) => new Set(prev).add(g.id))}
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute top-2 left-2">
                            <input type="checkbox"checked={checked} readOnly className="rounded text-[#e5373f]" />
                          </div>
                          <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2 text-white">
                            <p className="text-[10px] font-bold truncate">{g.userEmail ? g.userEmail.split('@')[0] : 'User'}</p>
                            <p className="text-[9px] opacity-70 truncate">{g.prompt || 'Fashion Render'}</p>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )
            )}
          </div>

          {/* Modal Footer (Sticky Selection Bar) */}
          <div className="p-4 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3 bg-black/40">
            <div className="text-xs">
              <span className="font-bold text-[#e5373f]">{selectedAssetUrls.length}</span> asset{selectedAssetUrls.length === 1 ? '' : 's'} selected
              {selectedAssetUrls.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedAssetUrls([])}
                  className="ml-3 text-[11px] opacity-60 hover:opacity-100 underline cursor-pointer"
                >
                  Clear Selection
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => { setShowAssetPickerModal(false); setSelectedAssetUrls([]); }}
                className="px-4 py-2 rounded-xl border border-white/15 hover:bg-white/10 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>

              {selectedAssetUrls.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setDispatchType('photo');
                      const newAssets = selectedAssetUrls.map((a) => ({
                        dataUrl: a.url,
                        name: a.name,
                        size: 500000,
                        type: 'photo'as const,
                        mimeType: 'image/png',
                        preview: a.url,
                      }));
                      setDispatchAssets((prev) => [...prev, ...newAssets]);
                      setDispatchFiles(newAssets);
                      if (selectedAssetUrls[0]?.userId) setDispatchRecipientId(selectedAssetUrls[0].userId);
                      setShowAssetPickerModal(false);
                    }}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Attach as Photos ({selectedAssetUrls.length})</span>
                  </button>

                  <button
                    type="button"
                    disabled={bundlingZip}
                    onClick={() => void handleBundleAssetsToZip(
                      selectedAssetUrls,
                      selectedAssetUrls[0]?.userId,
                      selectedAssetUrls[0]?.userEmail
                    )}
                    className="px-4 py-2 rounded-xl bg-[#e5373f] hover:bg-[#d42d35] text-white text-xs font-bold flex items-center gap-1.5 shadow cursor-pointer"
                  >
                    <FileArchive className="w-3.5 h-3.5" />
                    <span>{bundlingZip ? 'Compressing ZIP…' : `Bundle as ZIP (${selectedAssetUrls.length})`}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  /* ---------------------------------------------------- TAB: STORAGE */
  const renderStorage = () => {
    const limitMB = storageStats?.limitMB ?? 512;
    const usedMB = storageStats?.totalUsedMB ?? storageStats?.totalMB ?? 0;
    const remainingMB = storageStats?.remainingMB ?? Math.max(0, limitMB - usedMB);
    const pct = Math.min(100, Math.max(0, storageStats?.usedPercent ?? (limitMB > 0 ? (usedMB / limitMB) * 100 : 0)));
    const barColor = pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-emerald-500';

    const rawCollections = storageStats?.collections;
    const collectionRows: Array<{ name: string; count: number; sizeMB?: number }> = Array.isArray(rawCollections)
      ? rawCollections
      : rawCollections && typeof rawCollections === 'object'
        ? Object.entries(rawCollections).map(([name, val]) => ({
            name,
            count: val?.count ?? 0,
            sizeMB: val?.sizeMB ?? (typeof val?.sizeBytes === 'number' ? val.sizeBytes / (1024 * 1024) : undefined),
          }))
        : [];

    // Combine ALL deleted items across ALL users, sorted OLDEST deleted first (deletedAt asc)
    const allBinItems = [
      ...binGenerations.map((g) => ({
        key: `generation:${g.id}`,
        type: 'generation' as const,
        id: g.id,
        title: g.prompt ? g.prompt.slice(0, 60) : `Generation ${g.id.slice(0, 8)}`,
        email: g.userEmail || g.userId || 'Unknown',
        url: g.outputUrl || g.url || g.remoteUrl || g.highResUrl || '',
        deletedAt: g.deletedAt || g.createdAt || 0,
      })),
      ...binUploads.map((u) => ({
        key: `upload:${u.id}`,
        type: 'upload' as const,
        id: u.id,
        title: u.name || `Upload ${u.id.slice(0, 8)}`,
        email: u.userEmail || u.userId || 'Unknown',
        url: u.url || u.remoteUrl || '',
        deletedAt: u.deletedAt || u.at || 0,
      })),
      ...binRequests.map((r) => ({
        key: `request:${r.id}`,
        type: 'request' as const,
        id: r.id,
        title: r.prompt ? r.prompt.slice(0, 60) : `Request ${r.id.slice(0, 8)}`,
        email: r.userEmail || r.userId || 'Unknown',
        url: r.clothUrl || r.modelUrl || '',
        deletedAt: r.deletedAt || r.createdAt || 0,
      })),
      ...binDeliveries.map((d) => ({
        key: `delivery:${d.id}`,
        type: 'delivery' as const,
        id: d.id,
        title: d.title || `Delivery ${d.id.slice(0, 8)}`,
        email: d.recipientEmail || d.senderEmail || 'Unknown',
        url: d.fileUrl || d.mediaUrls?.[0] || '',
        deletedAt: d.deletedAt || d.createdAt || 0,
      })),
    ].sort((a, b) => a.deletedAt - b.deletedAt);

    // ALL uploaded images across ALL users, sorted OLDEST uploaded first (createdAt asc)
    const sortedUploads = [...storageUploads].sort(
      (a, b) => (a.createdAt || a.at || 0) - (b.createdAt || b.at || 0)
    );

    const allBinKeys = allBinItems.map((x) => x.key);
    const allBinSelected = allBinKeys.length > 0 && allBinKeys.every((k) => storageBinSelected.includes(k));

    const allUploadIds = sortedUploads.map((x) => x.id);
    const allUploadsSelected = allUploadIds.length > 0 && allUploadIds.every((id) => storageUploadsSelected.includes(id));

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Database Storage &amp; Cleanup</h2>
            <p className="text-xs opacity-60">
              Monitor MongoDB M0 usage, restore or purge Recycle Bin items, and clean up oldest uploaded assets across all users.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!window.confirm('Delete all MongoDB hosted_assets (base64 backups) to free space immediately?')) return;
                try {
                  const res = await api.adminPurgeHostedAssets();
                  setMigrateStatus(`Purged ${res.deletedCount} hosted_assets docs`);
                  void loadStorageStats();
                } catch (err: any) {
                  setMigrateStatus(err?.message || 'Purge failed');
                }
              }}
              className="rounded-xl bg-amber-600 hover:bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white transition cursor-pointer"
            >
              Purge hosted_assets
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!window.confirm('Delete ALL users generations, uploads, upload_sets, and hosted_assets from MongoDB? This unblocks 512MB quota immediately.')) return;
                try {
                  const res = await api.adminPurgeAllMedia();
                  setMigrateStatus(`Purged DB media: hosted=${res.deleted?.hosted_assets ?? 0}, gens=${res.deleted?.generations ?? 0}, uploads=${res.deleted?.user_uploads ?? 0}`);
                  void loadStorageStats();
                  void loadStorageUploads();
                  void loadBin();
                  void loadGenerations();
                } catch (err: any) {
                  setMigrateStatus(err?.message || 'Purge all failed');
                }
              }}
              className="rounded-xl bg-red-600 hover:bg-red-500 px-3.5 py-2 text-xs font-semibold text-white transition cursor-pointer"
            >
              Reset All DB Media
            </button>
            <button
              type="button"
              disabled={storageStatsLoading || storageUploadsLoading || binLoading}
              onClick={() => {
                void loadStorageStats();
                void loadStorageUploads();
                void loadBin();
              }}
              className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50 text-gray-800' : 'border-white/15 bg-white/5 hover:bg-white/10 text-white'
                }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${(storageStatsLoading || storageUploadsLoading || binLoading) ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Storage Usage Progress Bar Card */}
        <section className={cardClass}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 opacity-70" />
              <h3 className="text-xs font-bold uppercase tracking-wider opacity-75">MongoDB M0 Storage Usage</h3>
            </div>
            <div className="text-xs font-semibold tabular-nums">
              <span>{usedMB.toFixed(2)} MB</span>
              <span className="opacity-50"> / {limitMB} MB</span>
              <span className="ml-2 opacity-65">({remainingMB.toFixed(2)} MB remaining)</span>
            </div>
          </div>

          <div className={`h-3 w-full overflow-hidden rounded-full ${isLight ? 'bg-gray-200' : 'bg-white/10'}`}>
            <div
              className={`h-full rounded-full transition-all duration-300 ${barColor}`}
              style={{ width: `${pct}%` }}
            />
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] opacity-60">
            <span>{pct.toFixed(1)}% used</span>
            <span>{storageStatsLoading ? 'Loading stats…' : 'M0 Free Tier Cap: 512 MB'}</span>
          </div>

          {collectionRows.length > 0 && (
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {collectionRows.map((c) => (
                <div
                  key={c.name}
                  className={`rounded-xl border px-3 py-2.5 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-white/[0.03]'}`}
                >
                  <p className="text-[10px] font-mono uppercase tracking-wider opacity-55 truncate" title={c.name}>{c.name}</p>
                  <p className="mt-1 text-base font-bold tabular-nums">{c.count.toLocaleString()}</p>
                  <p className="text-[10px] opacity-55 tabular-nums">
                    {typeof c.sizeMB === 'number' ? `${c.sizeMB.toFixed(2)} MB` : 'docs'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Cloudinary Storage Usage Card */}
        <section className={cardClass}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 opacity-70" />
              <h3 className="text-xs font-bold uppercase tracking-wider opacity-75">Cloudinary Storage &amp; Credits</h3>
            </div>
            {storageStats?.cloudinary?.configured && !storageStats.cloudinary.error ? (
              <div className="text-xs font-semibold tabular-nums">
                <span>{(storageStats.cloudinary.creditsUsed ?? 0).toFixed(2)}</span>
                <span className="opacity-50"> / {storageStats.cloudinary.creditsLimit ?? 25} credits</span>
                <span className="ml-2 opacity-65">({storageStats.cloudinary.plan || 'Free'})</span>
              </div>
            ) : (
              <span className="text-xs opacity-75">
                {storageStats?.cloudinary?.reason
                  ? storageStats.cloudinary.reason
                  : storageStats?.cloudinary?.error
                    ? `Error: ${storageStats.cloudinary.error}`
                    : 'Not configured'}
              </span>
            )}
          </div>
          {storageStats?.cloudinary?.configured && !storageStats.cloudinary.error && (
            <>
              {storageStats.cloudinary.cutoffActive && (
                <div className="mb-3 rounded-xl border border-red-500/40 bg-red-500/15 px-3.5 py-2.5 text-xs font-medium text-red-200">
                  <span className="font-bold text-red-300">Auto-Cutoff Guard Active:</span> Cloudinary usage reached{' '}
                  {(storageStats.cloudinary.creditsUsed ?? 0).toFixed(2)} / {storageStats.cloudinary.creditsLimit ?? 25} credits
                  (limit: {storageStats.cloudinary.cutoffThreshold ?? 23}). New uploads are temporarily routed to ImgBB at full quality
                  and will automatically sync back to Cloudinary once credits renew.
                </div>
              )}
              {(storageStats.cloudinary.pendingCutoffSyncCount ?? 0) > 0 && (
                <div className="mb-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-200">
                  {storageStats.cloudinary.pendingCutoffSyncCount} cutoff-period ImgBB image(s) queued — they automatically move back to Cloudinary as soon as credits drop below {storageStats.cloudinary.cutoffThreshold ?? 23}.
                </div>
              )}
              <div className={`h-3 w-full overflow-hidden rounded-full ${isLight ? 'bg-gray-200' : 'bg-white/10'}`}>
                <div
                  className={`h-full rounded-full transition-all duration-300 ${(storageStats.cloudinary.cutoffActive || (storageStats.cloudinary.creditsPercent ?? 0) >= 90) ? 'bg-red-500' : (storageStats.cloudinary.creditsPercent ?? 0) >= 75 ? 'bg-amber-500' : 'bg-sky-500'}`}
                  style={{ width: `${Math.min(100, Math.max(0, storageStats.cloudinary.creditsPercent ?? 0))}%` }}
                />
              </div>
              <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div className={`rounded-xl border px-3 py-2 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-white/[0.03]'}`}>
                  <p className="text-[10px] font-mono uppercase opacity-55">Storage</p>
                  <p className="mt-0.5 text-sm font-bold tabular-nums">{(storageStats.cloudinary.storageMB ?? 0).toFixed(2)} MB</p>
                </div>
                <div className={`rounded-xl border px-3 py-2 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-white/[0.03]'}`}>
                  <p className="text-[10px] font-mono uppercase opacity-55">Bandwidth</p>
                  <p className="mt-0.5 text-sm font-bold tabular-nums">{(storageStats.cloudinary.bandwidthMB ?? 0).toFixed(2)} MB</p>
                </div>
                <div className={`rounded-xl border px-3 py-2 ${isLight ? 'border-gray-200 bg-gray-50' : 'border-white/10 bg-white/[0.03]'}`}>
                  <p className="text-[10px] font-mono uppercase opacity-55">Transformations</p>
                  <p className="mt-0.5 text-sm font-bold tabular-nums">{(storageStats.cloudinary.transformations ?? 0).toLocaleString()}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                <span className="text-[11px] opacity-70">
                  {migrateStatus || 'Safely move MongoDB hosted_assets (base64) to Cloudinary to free M0 space.'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleMigrateHostedToCloudinary()}
                  disabled={migratingCdn}
                  className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3 py-1.5 text-[11px] font-semibold text-white transition cursor-pointer"
                >
                  {migratingCdn ? 'Migrating…' : 'Migrate hosted_assets → Cloudinary'}
                </button>
              </div>
            </>
          )}
        </section>

        {/* Bulk Upload Ready-to-Use ZIP / Images (15-batch) */}
        <section className={cardClass}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider opacity-75 flex items-center gap-2">
                <UploadCloud className="h-4 w-4 text-[#2563EB]" />
                <span>Bulk Upload Ready-to-Use ZIP / Images (15-batch)</span>
              </h3>
              <p className="text-[11px] opacity-60 mt-0.5">
                Upload a ZIP (e.g. <code>E:\11actual.zip</code>) or multiple images in exact natural filename sequence straight into Ready to Use.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="email"
                value={readyImportEmail}
                onChange={(e) => setReadyImportEmail(e.target.value)}
                placeholder="order@shivnaresh.com"
                className={`rounded-xl border px-3 py-1.5 text-xs min-w-[200px] focus:outline-none focus:border-[#2563EB] ${isLight ? 'border-gray-300 bg-white text-gray-900' : 'border-white/15 bg-black/50 text-white'}`}
              />
              <input
                ref={readyImportInputRef}
                type="file"
                accept=".zip,image/*"
                multiple
                className="hidden"
                onChange={(e) => void handleBulkImportReady(e.target.files)}
              />
              <button
                type="button"
                disabled={readyImportBusy}
                onClick={() => readyImportInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                <UploadCloud className="h-3.5 w-3.5" />
                <span>{readyImportBusy ? 'Uploading…' : 'Upload ZIP / Images'}</span>
              </button>
            </div>
          </div>
          {readyImportStatus && (
            <p className={`mt-2.5 text-xs font-medium ${readyImportStatus.startsWith('Error:') ? 'text-red-500' : readyImportStatus.startsWith('Done:') ? 'text-emerald-500' : 'text-[#2563EB]'}`}>
              {readyImportStatus}
            </p>
          )}
        </section>

        {/* Sub-tabs: Recycle Bin | All Uploaded */}
        <div className={`flex flex-wrap items-center gap-2 border-b pb-3 ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
          <button
            type="button"
            onClick={() => setStorageSubTab('bin')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition cursor-pointer ${storageSubTab === 'bin'
              ? isLight ? 'bg-gray-900 text-white' : 'bg-white text-black'
              : isLight ? 'text-gray-600 hover:bg-gray-100' : 'text-white/60 hover:bg-white/10'
              }`}
          >
            Recycle Bin ({allBinItems.length})
          </button>
          <button
            type="button"
            onClick={() => setStorageSubTab('uploads')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition cursor-pointer ${storageSubTab === 'uploads'
              ? isLight ? 'bg-gray-900 text-white' : 'bg-white text-black'
              : isLight ? 'text-gray-600 hover:bg-gray-100' : 'text-white/60 hover:bg-white/10'
              }`}
          >
            All Uploaded ({sortedUploads.length})
          </button>
        </div>

        {/* Sub-tab 1: Recycle Bin (Oldest Deleted First) */}
        {storageSubTab === 'bin' && (
          <section className={cardClass}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={allBinItems.length === 0 || storageBusy}
                  onClick={() => setStorageBinSelected(allBinSelected ? [] : allBinKeys)}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-40 ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50' : 'border-white/15 bg-white/5 hover:bg-white/10'
                    }`}
                >
                  {allBinSelected ? 'Deselect All' : 'Select All'}
                </button>
                <button
                  type="button"
                  disabled={storageBinSelected.length === 0 || storageBusy}
                  onClick={() => void handleStorageBinBatchRestore(storageBinSelected)}
                  className="flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Restore Selected ({storageBinSelected.length})</span>
                </button>
                <button
                  type="button"
                  disabled={storageBinSelected.length === 0 || storageBusy}
                  onClick={() => void handleStorageBinBatchDelete(storageBinSelected)}
                  className="flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Forever ({storageBinSelected.length})</span>
                </button>
              </div>
              <span className="text-[11px] opacity-55">Sorted: oldest deleted first</span>
            </div>

            {binLoading && allBinItems.length === 0 ? (
              <p className="py-10 text-center text-xs opacity-60">Loading Recycle Bin…</p>
            ) : allBinItems.length === 0 ? (
              <p className="py-10 text-center text-xs opacity-60">Recycle Bin is empty.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {allBinItems.map((item) => {
                  const checked = storageBinSelected.includes(item.key);
                  return (
                    <label
                      key={item.key}
                      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition ${checked
                        ? isLight ? 'border-emerald-500 bg-emerald-50/50' : 'border-emerald-500/60 bg-emerald-500/10'
                        : isLight ? 'border-gray-200 bg-white hover:bg-gray-50' : 'border-white/10 bg-white/[0.02] hover:bg-white/[0.05]'
                        }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setStorageBinSelected((prev) =>
                            prev.includes(item.key) ? prev.filter((k) => k !== item.key) : [...prev, item.key]
                          )
                        }
                        className="mt-1 h-4 w-4 shrink-0 accent-emerald-500 cursor-pointer"
                      />
                      {item.url ? (
                        <img
                          src={getThumbnailUrl(item.url, 160)}
                          alt={item.title}
                          loading="lazy"
                          className="h-14 w-14 shrink-0 rounded-lg object-cover border border-black/10"
                        />
                      ) : (
                        <div className={`h-14 w-14 shrink-0 rounded-lg flex items-center justify-center ${isLight ? 'bg-gray-100 text-gray-400' : 'bg-white/5 text-white/30'}`}>
                          <Trash2 className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${isLight ? 'bg-gray-200 text-gray-700' : 'bg-white/10 text-white/75'}`}>
                            {item.type}
                          </span>
                          <span className="truncate text-xs font-semibold">{item.title}</span>
                        </div>
                        <p className="mt-1 truncate text-[11px] opacity-60">{item.email}</p>
                        <p className="mt-0.5 text-[10px] opacity-50 tabular-nums">
                          Deleted: {item.deletedAt ? new Date(item.deletedAt).toLocaleString() : 'Unknown'}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Sub-tab 2: All Uploaded (Oldest Uploaded First) */}
        {storageSubTab === 'uploads' && (
          <section className={cardClass}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={sortedUploads.length === 0 || storageBusy}
                  onClick={() => setStorageUploadsSelected(allUploadsSelected ? [] : allUploadIds)}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-40 ${isLight ? 'border-gray-300 bg-white hover:bg-gray-50' : 'border-white/15 bg-white/5 hover:bg-white/10'
                    }`}
                >
                  {allUploadsSelected ? 'Deselect All' : 'Select All'}
                </button>
                <button
                  type="button"
                  disabled={storageUploadsSelected.length === 0 || storageBusy}
                  onClick={() => void handleStorageUploadsBatchDelete(storageUploadsSelected, false)}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Selected ({storageUploadsSelected.length})</span>
                </button>
                <button
                  type="button"
                  disabled={storageUploadsSelected.length === 0 || storageBusy}
                  onClick={() => void handleStorageUploadsBatchDelete(storageUploadsSelected, true)}
                  className="flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Complete Delete ({storageUploadsSelected.length})</span>
                </button>
              </div>
              <span className="text-[11px] opacity-55">Sorted: oldest uploaded first</span>
            </div>

            {storageUploadsLoading && sortedUploads.length === 0 ? (
              <p className="py-10 text-center text-xs opacity-60">Loading uploaded images…</p>
            ) : sortedUploads.length === 0 ? (
              <p className="py-10 text-center text-xs opacity-60">No uploaded images found.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {sortedUploads.map((item) => {
                  const checked = storageUploadsSelected.includes(item.id);
                  const ts = item.createdAt || item.at || 0;
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition ${checked
                        ? isLight ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]' : 'border-amber-500/60 bg-amber-500/10'
                        : isLight ? 'border-gray-200 bg-white hover:bg-gray-50' : 'border-white/10 bg-white/[0.02] hover:bg-white/[0.05]'
                        }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setStorageUploadsSelected((prev) =>
                            prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]
                          )
                        }
                        className="mt-1 h-4 w-4 shrink-0 accent-amber-500 cursor-pointer"
                      />
                      {item.url ? (
                        <img
                          src={getThumbnailUrl(item.url, 160)}
                          alt={item.name || 'Upload'}
                          loading="lazy"
                          className="h-14 w-14 shrink-0 rounded-lg object-cover border border-black/10"
                        />
                      ) : (
                        <div className={`h-14 w-14 shrink-0 rounded-lg flex items-center justify-center ${isLight ? 'bg-gray-100 text-gray-400' : 'bg-white/5 text-white/30'}`}>
                          <HardDrive className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {item.kind && (
                            <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${isLight ? 'bg-gray-200 text-gray-700' : 'bg-white/10 text-white/75'}`}>
                              {item.kind}
                            </span>
                          )}
                          {item.deleted && (
                            <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red-400">
                              In Bin
                            </span>
                          )}
                          <span className="truncate text-xs font-semibold">{item.name || item.id.slice(0, 12)}</span>
                        </div>
                        <p className="mt-1 truncate text-[11px] opacity-60">{item.userEmail || item.userId || 'Unknown'}</p>
                        <p className="mt-0.5 text-[10px] opacity-50 tabular-nums">
                          Uploaded: {ts ? new Date(ts).toLocaleString() : 'Unknown'}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    );
  };

  return shell(
    <div>
      {activeTab === 'overview' && renderOverview()}
      {activeTab === 'requests' && renderRequests()}
      {activeTab === 'user-sets' && renderUserSets()}
      {activeTab === 'users' && renderUsers()}
      {activeTab === 'gateway' && renderGateway()}
      {activeTab === 'generations' && renderGenerations()}
      {activeTab === 'storage' && renderStorage()}
      {activeTab === 'features' && renderFeatureControls()}
      {activeTab === 'live-help' && <AdminLiveHelpTab isLight={isLight} />}
      {activeTab === 'cursor' && renderCursorSettings()}
      {activeTab === 'settings' && renderSettings()}
      {activeTab === 'models' && renderModels()}
      {activeTab === 'photoshoots' && renderPhotoshootsTab()}
      {activeTab === 'problems' && renderProblems()}
      {showAssetPickerModal && renderAssetPickerModal()}
    </div>,
  );
}
