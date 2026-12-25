import { defineUi } from '../../core/module'
import { TeamList } from './list'
import { OfferButton } from './offer'
import { strings } from './strings'

export default defineUi({
  id: 'team',
  strings,
  slots: {
    templateRow: { order: 10, component: ({ item }) => <OfferButton kind="template" item={item} /> },
    recipeRow: { order: 10, component: ({ item }) => <OfferButton kind="recipe" item={item} /> },
    templatesBelow: { order: 10, component: () => <TeamList kind="template" /> },
    recipesBelow: { order: 10, component: () => <TeamList kind="recipe" /> },
  },
})
