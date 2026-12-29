import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { GoalForm, type GoalFormValues } from './goal-form'
import { useUIStore } from '@/stores/ui-store'
import { GoalChangedError, useGoalStore, type GoalWithProgress } from '@/stores/goal-store'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { getErrorMessage } from '@/lib/errors'

export function GoalDialog() {
  const { t } = useTranslation('goals')
  const { t: tCommon } = useTranslation('common')
  const [isLoading, setIsLoading] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const { goalDialogOpen, editingGoalId, closeGoalDialog } = useUIStore()
  const { add, update, getById } = useGoalStore()

  const goal = editingGoalId ? getById(editingGoalId) : undefined
  const isEditing = !!editingGoalId

  const handleSubmit = async (
    data: GoalFormValues,
    opened: GoalWithProgress | undefined,
    onStale: () => void
  ) => {
    setIsLoading(true)
    try {
      const formData = {
        name: data.name,
        targetAmount: data.targetAmount,
        currentAmount: data.currentAmount,
        deadline: data.deadline || null,
        accountId: data.accountId || null,
        icon: data.icon,
        color: data.color,
        notes: data.notes || null,
        currency: data.currency,
      }

      if (isEditing && editingGoalId) {
        if (!opened) throw new GoalChangedError()
        await update(editingGoalId, formData, opened)
        toast.success(t('toast.updated'))
      } else {
        await add(formData)
        toast.success(t('toast.created'))
      }
      closeGoalDialog()
    } catch (error) {
      if (error instanceof GoalChangedError) onStale()
      else toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setIsLoading(false)
    }
  }

  const handleRequestClose = () => {
    if (isLoading) return
    if (isDirty) {
      setConfirmDiscardOpen(true)
      return
    }
    closeGoalDialog()
  }

  return (
    <>
      <Dialog open={goalDialogOpen} onOpenChange={(open) => !open && handleRequestClose()}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{isEditing ? t('editGoal') : t('addGoal')}</DialogTitle>
            <DialogDescription>
              {isEditing ? t('dialog.editDescription') : t('dialog.addDescription')}
            </DialogDescription>
          </DialogHeader>
          <GoalForm
            key={editingGoalId || 'new'}
            goal={goal}
            editing={isEditing}
            onSubmit={handleSubmit}
            isLoading={isLoading}
            onDirtyChange={setIsDirty}
          />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDiscardOpen}
        onOpenChange={setConfirmDiscardOpen}
        title={t('discard.title')}
        description={t('discard.description')}
        confirmLabel={t('discard.confirm')}
        cancelLabel={tCommon('actions.cancel')}
        variant="destructive"
        onConfirm={() => {
          setConfirmDiscardOpen(false)
          closeGoalDialog()
        }}
      />
    </>
  )
}
