import { stopLinkContract } from '@shared/contracts/stoplink'
import { client, useEvent } from '../../core/api'
import { useQuery } from '../../core/query'

export const stopLink = client(stopLinkContract)

export function useStopLink() {
  const query = useQuery('stoplink.state', () => stopLink.state())
  useEvent(stopLinkContract, 'changed', query.reload)
  return query.data
}
