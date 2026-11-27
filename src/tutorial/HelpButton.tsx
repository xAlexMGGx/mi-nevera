import { useTranslation } from 'react-i18next'
import { QuestionIcon } from '../components/icons'
import { topBarIcon } from '../components/Screen'
import { useTour } from './Tour'

/** "?" al lado del engranaje: el tutorial, empezando por esta pantalla. */
export function HelpButton() {
  const { t } = useTranslation()
  const { start } = useTour()
  return (
    <button type="button" data-tour="help" aria-label={t('tutorial.open')} onClick={start} className={topBarIcon}>
      <QuestionIcon />
    </button>
  )
}
