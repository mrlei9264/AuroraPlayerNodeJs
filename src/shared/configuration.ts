import type { AppSettingsData } from './settings'

export const INTERFACE_PREFERENCE_KEYS = {
  libraryView: 'aurora.library.view.v1',
  librarySort: 'aurora.library.sort.v1',
  libraryCollections: 'aurora.library.collections.v1',
  libraryBrowse: 'aurora.library.browse.v1',
  libraryScroll: 'aurora.library.scroll.v1',
  networkSidebarWidth: 'aurora.network.sidebar-width.v1'
} as const

export type InterfacePreferences = Partial<Record<keyof typeof INTERFACE_PREFERENCE_KEYS | 'playbackControls', string>>

export type ConfigurationExportResult =
  | { status: 'cancelled' | 'exported' | 'passwordRequired' }
  | { status: 'unavailableCredentials'; sources: string[] }
  | { status: 'unavailableFiles'; files: string[] }

export type ConfigurationImportChoice = 'restore' | 'redownload'

export interface ConfigurationImportConfirmation {
  legacy: boolean
  redownloadCount: number
  localMediaRecordsOnly: boolean
}

export type ConfigurationImportResult =
  | { status: 'cancelled' | 'invalid' | 'restartPending' }
  | { status: 'password' }
  | ({ status: 'confirmation' } & ConfigurationImportConfirmation)
  | { status: 'imported'; settings: AppSettingsData; preferences: InterfacePreferences;
      legacy: boolean; missingMedia: number; missingDownloads: number; missingAuthentication: string[] }
